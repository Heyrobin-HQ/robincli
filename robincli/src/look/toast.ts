/**
 * A notice from Windows itself, for the terminals there that know no way to show one. Windows brings all it takes: its own
 * PowerShell reads the few lines below. No script is installed and no sound is made. The lines began as pi-notify 1.5.0
 * (licences/pi-notify.txt).
 */
import { spawn } from "node:child_process";
import { powershellOf } from "../../../cli/src/programs.ts";

const RUNTIME = "ContentType = WindowsRuntime";
/**
 * Of a program without a name in this place Windows shows nothing, and says nothing about it (Windows 11, build 26300).
 * It lies outside our folders, so an uninstaller has to take it away (README).
 */
const NAME = "'HKEY_CURRENT_USER\\Software\\Classes\\AppUserModelId\\RobinCode'";
/** The words come in through the environment, so none of them can end a string here. A window's second notice replaces its first. */
const SCRIPT = [
  `[Microsoft.Win32.Registry]::SetValue(${NAME}, 'DisplayName', 'RobinCLI')`,
  `[Microsoft.Win32.Registry]::SetValue(${NAME}, 'IconUri', $env:ROBIN_ICON)`,
  `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ${RUNTIME}] > $null`,
  `[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ${RUNTIME}] > $null`,
  "$xml = [Windows.Data.Xml.Dom.XmlDocument]::new()",
  "$words = [Security.SecurityElement]::Escape($env:ROBIN_WORDS)",
  "$xml.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>' + $words + '</text></binding></visual><audio silent=\"true\"/></toast>')",
  "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
  "$toast.Tag = $env:ROBIN_WINDOW",
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('RobinCode').Show($toast)",
].join("; ");

/** `icon`: the picture beside the name. It stays where it is, because Windows reads it again later. */
export function command(words: string, icon: string, env: NodeJS.ProcessEnv) {
  return {
    program: env.ROBINCODE_POWERSHELL ?? powershellOf(env),
    args: ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
    env: { ...env, ROBIN_WORDS: words, ROBIN_ICON: icon, ROBIN_WINDOW: String(process.pid) },
  };
}

export function toast(words: string, icon: string): void {
  const { program, args, env } = command(words, icon, process.env);
  const child = spawn(program, args, { env, stdio: "ignore", windowsHide: true });
  // A notice that could not be shown is no reason to disturb anybody.
  child.on("error", () => {});
  child.unref();
}
