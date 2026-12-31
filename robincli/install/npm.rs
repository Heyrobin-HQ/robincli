// robin.exe in the npm package on Windows. npm writes robin.cmd itself: for a `bin` that starts with #! it starts `node`
// by name, and cmd.exe looks into the current folder first, so a node.exe in a stranger's folder would run. For an .exe it
// starts the file by its full path. This one starts the program in the package for this computer, by full path too.
// npm does the updates of this install, so there are no version folders here (starter/robin.rs has those).
use std::{
    env,
    process::{exit, Command},
};

unsafe extern "system" {
    fn SetConsoleCtrlHandler(handler: Option<extern "system" fn(u32) -> i32>, add: i32) -> i32;
}
/// Ctrl+C belongs to the program. If the starter ended on it, the shell would take the terminal back too early.
extern "system" fn leave_it_to_the_program(_: u32) -> i32 {
    1
}

fn main() {
    let own = env::current_exe().expect("a path");
    // As starter/robin.rs does: npm's robin.cmd and heyrobin.cmd each start a file of that name.
    let is_long = own.file_stem().is_some_and(|stem| stem.eq_ignore_ascii_case("heyrobin"));
    let called = if is_long { "heyrobin" } else { "robin" };
    let package = own.parent().and_then(|bin| bin.parent()).expect("a folder");
    // npm puts the platform's package inside this one or beside it.
    let folder = [package.join("node_modules"), package.join("..")]
        .iter()
        .map(|place| place.join("heyrobin-win32-x64").join("program"))
        .find(|folder| folder.join("node.exe").is_file() && folder.join("cli.js").is_file());
    let Some(folder) = folder else {
        eprintln!("A part of RobinCLI is missing. Install it again: npm install -g heyrobin");
        exit(1)
    };
    unsafe {
        SetConsoleCtrlHandler(Some(leave_it_to_the_program), 1);
    }
    // The same switch as in starter/robin.rs: V8 only takes compiled code made under it.
    let status = Command::new(folder.join("node.exe")).arg("--max-semi-space-size=4").arg(folder.join("cli.js")).args(env::args_os().skip(1)).env("ROBINCODE_NAME", called).status();
    exit(status.ok().and_then(|status| status.code()).unwrap_or(1))
}
