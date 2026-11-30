/**
 * Linux tray provider: a Python GTK script using AppIndicator (Ayatana or
 * legacy) with a Gtk.StatusIcon fallback. It reads status from the app's
 * world-readable status file (the control socket is owned by the root service
 * and unreachable from this user process) and treats a live PID as "running".
 * The menu mirrors the Windows tray item-for-item, revealing items
 * from the status fields present (an "Open <app>" item when an `appUrl` is set).
 * Desktop Linux tray
 * support is best-effort: the script exits with code 3 when GTK bindings are
 * missing and the runner explains the CLI remains available.
 */
import { linuxJournalViewerScript } from './linux-journal-viewer.js'
import { englishTrayText, TRAY_RELAUNCH_EXIT_CODE, type TrayText } from './tray-text.js'

export function generateLinuxTrayScript(input: {
  iconPath: string
  appName: string
  statusFile: string
  serviceId: string
  exePath: string
  /** The menu's wording, already in the shown language; English when omitted. */
  text?: TrayText
  /**
   * The status file's `locale` the text was chosen for ('' when it had none). When the file later
   * names a different one, the script exits with {@link TRAY_RELAUNCH_EXIT_CODE} so the runner
   * starts it again in the new language. Omitted: the tray never relaunches for a language change.
   */
  localeSource?: string
}): string {
  const text = input.text ?? englishTrayText(input.appName)
  const localeSource = input.localeSource === undefined ? 'None' : pyQuote(input.localeSource)
  return `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import json
import os
import subprocess
import sys

STATUS_FILE = ${pyQuote(input.statusFile)}
SERVICE_UNIT = ${pyQuote(`${input.serviceId}.service`)}
ICON_PATH = ${pyQuote(input.iconPath)}
APP_NAME = ${pyQuote(input.appName)}
EXE_PATH = ${pyQuote(input.exePath)}
# The host's wording, already in the shown language. Values that carry a placeholder in braces
# ({status}, {unit}, ...) are filled in with str.replace, never str.format, so a translation that
# contains other braces cannot break them.
TEXT = ${pyDict(text)}
# The status file's locale this menu was built for (None: never relaunch for a language change).
LOCALE_SOURCE = ${localeSource}
RELAUNCH = False

try:
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk, GLib, Gdk
except (ImportError, ValueError):
    sys.stderr.write("GTK introspection bindings (python3-gi) are not available.\\n")
    sys.exit(3)

AppIndicator3 = None
try:
    gi.require_version("AyatanaAppIndicator3", "0.1")
    from gi.repository import AyatanaAppIndicator3 as AppIndicator3
except (ImportError, ValueError):
    try:
        gi.require_version("AppIndicator3", "0.1")
        from gi.repository import AppIndicator3
    except (ImportError, ValueError):
        AppIndicator3 = None

${linuxJournalViewerScript}

def bridge_status():
    try:
        with open(STATUS_FILE, encoding="utf-8") as handle:
            status = json.load(handle)
    except Exception:
        return None
    pid = status.get("pid")
    if not pid:
        return None
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return None
    except PermissionError:
        pass  # exists but owned by the service account, still alive
    except Exception:
        return None
    return status


class Tray:
    def __init__(self):
        self.connect_url = ""
        self.workspace_url = ""
        self.connect_code = ""
        self.app_url = ""
        self.menu = Gtk.Menu()
        self.open_item = Gtk.MenuItem(label=TEXT["open"])
        self.open_item.connect("activate", self.open_app)
        self.menu.append(self.open_item)
        self.status_item = Gtk.MenuItem(label=TEXT["starting"])
        self.status_item.set_sensitive(False)
        self.menu.append(self.status_item)
        self.version_item = Gtk.MenuItem(label="")
        self.version_item.set_sensitive(False)
        self.menu.append(self.version_item)
        self.code_item = Gtk.MenuItem(label="")
        self.code_item.set_sensitive(False)
        self.menu.append(self.code_item)
        self.connect_item = Gtk.MenuItem(label=TEXT["openConnectPage"])
        self.connect_item.connect("activate", self.open_connect_page)
        self.menu.append(self.connect_item)
        # The paired counterpart of "Open connect page": once there is a
        # workspace, that is what the tray is asked for, not a pairing code.
        self.workspace_item = Gtk.MenuItem(label=TEXT["openWorkspace"])
        self.workspace_item.connect("activate", self.open_workspace)
        self.menu.append(self.workspace_item)
        self.copy_code_item = Gtk.MenuItem(label=TEXT["copyConnectCode"])
        self.copy_code_item.connect("activate", self.copy_connect_code)
        self.menu.append(self.copy_code_item)
        self.menu.append(Gtk.SeparatorMenuItem())
        self.start_service_item = Gtk.MenuItem(label=TEXT["startService"])
        self.start_service_item.connect("activate", self.start_service)
        self.menu.append(self.start_service_item)
        self.stop_service_item = Gtk.MenuItem(label=TEXT["stopService"])
        self.stop_service_item.connect("activate", self.stop_service)
        self.menu.append(self.stop_service_item)
        self.restart_service_item = Gtk.MenuItem(label=TEXT["restartService"])
        self.restart_service_item.connect("activate", self.restart_service)
        self.menu.append(self.restart_service_item)
        self.update_item = Gtk.MenuItem(label=TEXT["update"])
        self.update_item.connect("activate", self.update_bridge)
        self.menu.append(self.update_item)
        logs_item = Gtk.MenuItem(label=TEXT["viewLogs"])
        logs_item.connect("activate", self.view_logs)
        self.menu.append(logs_item)
        uninstall_item = Gtk.MenuItem(label=TEXT["uninstall"])
        uninstall_item.connect("activate", self.uninstall_bridge)
        self.menu.append(uninstall_item)
        quit_item = Gtk.MenuItem(label=TEXT["quit"])
        quit_item.connect("activate", Gtk.main_quit)
        self.menu.append(quit_item)
        self.menu.show_all()
        self.open_item.hide()
        self.version_item.hide()
        self.code_item.hide()
        self.connect_item.hide()
        self.copy_code_item.hide()
        self.update_item.hide()
        self.start_service_item.hide()
        self.stop_service_item.hide()
        self.restart_service_item.hide()

        if AppIndicator3 is not None:
            self.indicator = AppIndicator3.Indicator.new(
                "printstream-bridge-tray", ICON_PATH,
                AppIndicator3.IndicatorCategory.APPLICATION_STATUS)
            self.indicator.set_status(AppIndicator3.IndicatorStatus.ACTIVE)
            self.indicator.set_title(APP_NAME)
            self.indicator.set_menu(self.menu)
            self.status_icon = None
        else:
            self.indicator = None
            self.status_icon = Gtk.StatusIcon.new_from_file(ICON_PATH)
            self.status_icon.set_tooltip_text(APP_NAME)
            self.status_icon.connect("popup-menu", self.on_popup)

        GLib.timeout_add_seconds(5, self.refresh)
        self.refresh()

    def on_popup(self, icon, button, activate_time):
        self.menu.popup(None, None, Gtk.StatusIcon.position_menu, icon, button, activate_time)

    def open_app(self, *_args):
        if self.app_url:
            try:
                subprocess.Popen(["xdg-open", self.app_url])
            except Exception:
                pass

    def view_logs(self, *_args):
        show_service_logs()

    def open_connect_page(self, *_args):
        if self.connect_url:
            try:
                subprocess.Popen(["xdg-open", self.connect_url])
            except Exception:
                pass

    def open_workspace(self, *_args):
        if self.workspace_url:
            try:
                subprocess.Popen(["xdg-open", self.workspace_url])
            except Exception:
                pass

    def copy_connect_code(self, *_args):
        if self.connect_code:
            clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
            clipboard.set_text(self.connect_code, -1)
            clipboard.store()

    def update_bridge(self, *_args):
        # pkexec prompts for elevation so the install can reach the root service
        # and replace the binary.
        try:
            subprocess.Popen(["pkexec", EXE_PATH, "update", "apply"])
        except Exception:
            pass

    def start_service(self, *_args):
        try:
            subprocess.Popen(["pkexec", EXE_PATH, "service", "start"])
        except Exception:
            pass

    def stop_service(self, *_args):
        try:
            subprocess.Popen(["pkexec", EXE_PATH, "service", "stop"])
        except Exception:
            pass

    def restart_service(self, *_args):
        try:
            subprocess.Popen(["pkexec", EXE_PATH, "service", "restart"])
        except Exception:
            pass

    def uninstall_bridge(self, *_args):
        dialog = Gtk.MessageDialog(
            transient_for=None, flags=0, message_type=Gtk.MessageType.WARNING,
            text=TEXT["removeTitle"])
        dialog.format_secondary_text(
            TEXT["removeDetail"])
        dialog.add_button(TEXT["cancel"], Gtk.ResponseType.CANCEL)
        dialog.add_button(TEXT["keepData"], Gtk.ResponseType.NO)
        dialog.add_button(TEXT["deleteEverything"], Gtk.ResponseType.YES)
        response = dialog.run()
        dialog.destroy()
        if response == Gtk.ResponseType.CANCEL:
            return
        args = ["pkexec", EXE_PATH, "uninstall"]
        if response == Gtk.ResponseType.YES:
            args.append("--purge")
        try:
            subprocess.Popen(args)
        except Exception:
            pass
        Gtk.main_quit()

    def refresh(self):
        global RELAUNCH
        status = bridge_status()
        # The language the service now records differs from this menu's: start over in it.
        if status is not None and LOCALE_SOURCE is not None and (status.get("locale") or "") != LOCALE_SOURCE:
            RELAUNCH = True
            Gtk.main_quit()
            return False
        if status is None:
            self.status_item.set_label(TEXT["notRunning"])
            self.app_url = ""
            self.open_item.hide()
            self.version_item.hide()
            self.code_item.hide()
            self.connect_item.hide()
            self.copy_code_item.hide()
            self.connect_url = ""
            self.connect_code = ""
            self.workspace_url = ""
            self.workspace_item.hide()
            self.update_item.hide()
            self.start_service_item.show()
            self.stop_service_item.hide()
            self.restart_service_item.hide()
            if self.status_icon is not None:
                self.status_icon.set_tooltip_text(TEXT["notRunningTooltip"])
            return True
        # Workspace is optional even for a live bridge. Its absence never
        # means the server stopped, and a server uses appUrl instead.
        self.workspace_url = status.get("workspaceUrl") or ""
        if self.workspace_url:
            self.workspace_item.show()
        else:
            self.workspace_item.hide()
        # The tray's own wording for the lifecycle first (it matches the menu's language), then
        # the app's published label, then the raw token for an older service with neither.
        lifecycle = TEXT.get("lifecycle", {}).get(status.get("lifecycle", "")) or status.get("lifecycleLabel") or status.get("lifecycle", "unknown")
        self.status_item.set_label(TEXT["status"].replace("{status}", lifecycle))
        self.app_url = status.get("appUrl") or ""
        if self.app_url:
            self.open_item.show()
        else:
            self.open_item.hide()
        self.start_service_item.hide()
        self.stop_service_item.show()
        self.restart_service_item.show()
        # Server status carries a fingerprint string; bridge status carries an
        # object. Both providers retain these existing publisher contracts.
        build = status.get("build")
        if isinstance(build, str):
            version = build
        elif isinstance(build, dict):
            version = build.get("buildRevision") or build.get("releaseFingerprint")
        else:
            version = None
        if version:
            self.version_item.set_label(TEXT["version"].replace("{version}", str(version)[:12]))
            self.version_item.show()
        else:
            self.version_item.hide()
        code = status.get("connectCode")
        if code:
            self.connect_code = str(code)
            self.connect_url = status.get("connectUrl") or ""
            self.code_item.set_label(TEXT["connectCode"].replace("{code}", str(code)))
            self.code_item.show()
            if self.connect_url:
                self.connect_item.show()
            else:
                self.connect_item.hide()
            self.copy_code_item.show()
        else:
            self.connect_code = ""
            self.connect_url = ""
            self.code_item.hide()
            self.connect_item.hide()
            self.copy_code_item.hide()
        if status.get("updateAvailable"):
            self.update_item.show()
        else:
            self.update_item.hide()
        tooltip = TEXT["tooltip"].replace("{status}", lifecycle)
        if self.status_icon is not None:
            self.status_icon.set_tooltip_text(tooltip)
        return True


Tray()
Gtk.main()
if RELAUNCH:
    sys.exit(${TRAY_RELAUNCH_EXIT_CODE})
`
}

function pyQuote(value: string): string {
  return JSON.stringify(value)
}

/**
 * A Python dict literal of string values. JSON's object syntax is valid Python for string values,
 * and keeps non-ASCII text as UTF-8 (the script declares its encoding).
 */
function pyDict(values: TrayText): string {
  return JSON.stringify(values)
}
