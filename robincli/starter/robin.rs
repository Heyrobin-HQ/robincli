// robin.exe, the starter on a person's PATH. It never changes with an update: it picks a version folder and runs the
// program in it. src/updater.ts describes the folder.
//
// Three rules keep a bad version from locking anybody out:
//   1. A downloaded version is used only after it has answered for itself (--selfcheck loads the whole program), within
//      ten seconds. src/updater.ts asks that behind a chat and leaves `checked`; without it the starter asks here.
//   2. A version that was started twice without reaching its prompt is rolled back. While one of its windows is still
//      open, a start is not counted and nothing is rolled back.
//   3. One that dies within seconds of its first start is replaced by the old one in the same start.
// And where the version's Node is gone or blocked, the one before runs, with a sentence each time.
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{exit, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const EARLY_SECONDS: u64 = 15;
const MAX_TRIES: u32 = 2;
const CHECK_SECONDS: u64 = 10;
// One that was only too slow is asked again, this often in all (src/updater.ts).
const SLOW_TRIES: usize = 3;

#[cfg(windows)]
unsafe extern "system" {
    fn SetConsoleCtrlHandler(handler: Option<extern "system" fn(u32) -> i32>, add: i32) -> i32;
}
/// Ctrl+C belongs to the program. If the starter ended on it, the shell would take the terminal back too early.
#[cfg(windows)]
extern "system" fn leave_it_to_the_program(_: u32) -> i32 {
    1
}

/// Whether a window of the version in `folder` is still open: the program leaves `run.<pid>` there from its first moment.
fn is_open(folder: &Path) -> bool {
    let Ok(entries) = fs::read_dir(folder) else { return false };
    entries.flatten().filter_map(|entry| entry.file_name().to_str()?.strip_prefix("run.")?.parse().ok()).any(alive)
}

#[cfg(windows)]
fn alive(pid: u32) -> bool {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn GetExitCodeProcess(process: isize, code: *mut u32) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }
    const QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;
    unsafe {
        let process = OpenProcess(QUERY_LIMITED_INFORMATION, 0, pid);
        if process == 0 {
            return false;
        }
        let mut code = 0;
        let read = GetExitCodeProcess(process, &mut code);
        CloseHandle(process);
        read != 0 && code == STILL_ACTIVE
    }
}
#[cfg(not(windows))]
fn alive(pid: u32) -> bool {
    Path::new("/proc").join(pid.to_string()).exists()
}

/// A version name from a file, if it can't point anywhere outside the versions folder.
fn read(path: &Path) -> Option<String> {
    let text = fs::read_to_string(path).ok()?.trim().to_string();
    let plain = text.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    (!text.is_empty() && text.len() < 60 && plain && !text.starts_with('.')).then_some(text)
}

/// Written in one step, so a crash never leaves half a name.
fn write(path: &Path, text: &str) {
    let fresh = path.with_extension(format!("tmp{}", std::process::id()));
    if fs::write(&fresh, text).is_ok() && fs::rename(&fresh, path).is_err() {
        let _ = fs::remove_file(&fresh);
    }
}

const NODE: &str = if cfg!(windows) { "node.exe" } else { "node" };

fn program(folder: &Path) -> Command {
    let mut command = Command::new(folder.join(NODE));
    // Room for new objects. Node would let it grow to eight times this and keep it, which is a quarter of the memory of an open chat.
    command.arg("--max-semi-space-size=4").arg(folder.join("cli.js"));
    command
}

/// Whether the program in `folder` loads and says it is `version`. None: it took too long, and was ended with all it
/// started.
fn answers(folder: &Path, version: &str) -> Option<bool> {
    // To a file: a process the program left behind could hold a pipe open for ever.
    let answer = folder.join(format!("answer.{}", std::process::id()));
    let Ok(to) = fs::File::create(&answer) else { return Some(false) };
    let Ok(mut child) = program(folder).arg("--selfcheck").stdin(Stdio::null()).stdout(to).stderr(Stdio::null()).spawn() else { return Some(false) };
    let started = Instant::now();
    let passed = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status.success()),
            Ok(None) if started.elapsed() < Duration::from_secs(CHECK_SECONDS) => thread::sleep(Duration::from_millis(20)),
            _ => {
                end(child.id());
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let said = fs::read_to_string(&answer).unwrap_or_default();
    let _ = fs::remove_file(&answer);
    passed.map(|passed| passed && said.trim() == version)
}

/// Notes one more time that was too slow. True when that was the last one.
fn slow_again(folder: &Path) -> bool {
    let note = folder.join("slow");
    let times = fs::read_to_string(&note).unwrap_or_default() + "slow\n";
    let _ = fs::write(&note, &times);
    times.lines().count() >= SLOW_TRIES
}

/// The whole process tree, by Windows' own taskkill, by its full path.
fn end(pid: u32) {
    let root = env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Windows"));
    let _ = Command::new(root.join("System32\\taskkill.exe")).args(["/T", "/F", "/PID", &pid.to_string()]).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// The name this was started by. Where `robin` is another program, ours is opened as `robincode` (src/called.ts). Set
/// every time, so that nothing from outside decides it.
fn called() -> &'static str {
    let name = env::current_exe().ok().and_then(|path| path.file_stem().map(|stem| stem.to_ascii_lowercase()));
    if name.is_some_and(|name| name == "robincode") { "robincode" } else { "robin" }
}

fn main() {
    let install: PathBuf = env::current_exe().ok().and_then(|path| path.parent().map(Path::to_path_buf)).expect("a folder");
    let versions = install.join("versions");
    let (current, next, previous) = (install.join("current"), install.join("next"), install.join("previous"));

    if let Some(version) = read(&next) {
        let folder = versions.join(&version);
        let answer = if folder.join("checked").is_file() { Some(true) } else { answers(&folder, &version) };
        if answer == Some(true) {
            if let Some(old) = read(&current).filter(|old| *old != version) {
                write(&previous, &old);
            }
            write(&current, &version);
        } else {
            if answer == Some(false) || slow_again(&folder) {
                let _ = fs::write(folder.join("bad"), "did not start here");
            }
            if let Some(old) = read(&current) {
                eprintln!("RobinCLI {version} did not start, so {old} is running.");
            }
        }
        let _ = fs::remove_file(&next);
    }

    let Some(mut version) = read(&current) else {
        eprintln!("RobinCLI is not installed correctly. Install it again.");
        exit(1)
    };
    // Only a start without arguments has to reach the prompt. `robin login` never does.
    let opens_chat = env::args_os().len() == 1;
    let tries: u32 = fs::read_to_string(versions.join(&version).join("tries")).ok().and_then(|text| text.trim().parse().ok()).unwrap_or(0);
    let unproven = |version: &str| !versions.join(version).join("ok").exists();
    if unproven(&version) && tries >= MAX_TRIES && !is_open(&versions.join(&version)) {
        if let Some(old) = read(&previous) {
            let _ = fs::write(versions.join(&version).join("bad"), "never reached the prompt");
            eprintln!("RobinCLI {version} did not start, so {old} is back.");
            write(&current, &old);
            version = old;
        }
    }

    let first_time = opens_chat && unproven(&version);
    if first_time && !is_open(&versions.join(&version)) {
        write(&versions.join(&version).join("tries"), &(tries + 1).to_string());
    }
    #[cfg(windows)]
    unsafe {
        SetConsoleCtrlHandler(Some(leave_it_to_the_program), 1);
    }
    let run = |version: &str| {
        let status = program(&versions.join(version)).args(env::args_os().skip(1)).env("ROBINCODE_INSTALL", &install).env("ROBINCODE_NAME", called()).status();
        // None: it could not be opened at all.
        status.ok().map(|status| status.code().unwrap_or(1))
    };
    let gone = |version: &str| -> ! {
        eprintln!("RobinCLI {version} can't be opened. Install it again.");
        exit(1)
    };
    let started = Instant::now();
    let Some(code) = run(&version) else {
        let Some(old) = read(&previous).filter(|old| *old != version && versions.join(old).join(NODE).is_file()) else { gone(&version) };
        eprintln!("RobinCLI {version} can't be opened, so {old} is running.");
        // `current` stays: a virus scanner may give the file back.
        exit(run(&old).unwrap_or_else(|| gone(&version)))
    };
    if first_time && code != 0 && unproven(&version) && started.elapsed().as_secs() < EARLY_SECONDS {
        if let Some(old) = read(&previous).filter(|old| *old != version) {
            eprintln!("RobinCLI {version} did not start, so {old} is running.");
            let again = run(&old).unwrap_or(1);
            if again == 0 {
                let _ = fs::write(versions.join(&version).join("bad"), "never reached the prompt");
                write(&current, &old);
            }
            exit(again)
        }
    }
    exit(code)
}
