#!/usr/bin/env python3
"""Verify a persisted note after force-stop on a disposable Android emulator."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
from urllib.request import Request, urlopen
from uuid import uuid4
from xml.etree import ElementTree

APP = "io.cueledger"
ACTIVITY = APP + "/.MainActivity"
SDK = os.environ.get("ANDROID_HOME")
ADB = str(Path(SDK) / "platform-tools" / "adb") if SDK else shutil.which("adb")
UI_PATH = "/data/local/tmp/cueledger-ui.xml"
URL = "http://127.0.0.1:8771/v1/state"
VALUE = "Backstage" + uuid4().hex[:8]


def adb(*args):
    return subprocess.check_output([ADB, *args], text=True, timeout=20).strip()


def board():
    request = Request(URL, headers={"Authorization": "Bearer cueledger-lab-planner"})
    with urlopen(request, timeout=4) as response:
        return json.load(response)


def find(label, mode="text"):
    adb("shell", "uiautomator", "dump", UI_PATH)
    xml = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    for node in xml.iter("node"):
        if label in node.attrib.get(mode, ""):
            x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.attrib["bounds"]))
            if x2 > x1 and y2 > y1:
                return str((x1 + x2) // 2), str((y1 + y2) // 2)
    return None


def tap(label, mode="text", scroll=False):
    for _ in range(5):
        position = find(label, mode)
        if position:
            adb("shell", "input", "tap", *position)
            return
        if scroll:
            adb("shell", "input", "swipe", str(width // 2), str(height * 4 // 5),
                str(width // 2), str(height // 4), "350")
        time.sleep(0.3)
    raise AssertionError(f"Missing Android control: {label}")


def eventually(check, label):
    for _ in range(10):
        if check():
            return
        time.sleep(0.4)
    raise AssertionError(f"Expected Android state: {label}")


if __name__ == "__main__":
    if not ADB or not adb("shell", "getprop", "ro.boot.qemu") == "1":
        raise SystemExit("Use an Android emulator and make adb available.")
    size = re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1]
    width, height = map(int, size)
    first = board()
    assert first["cues"][0]["status"] == "queued", "Use a fresh rehearsal."
    cue_id = first["cues"][0]["id"]
    adb("shell", "wm", "dismiss-keyguard")
    adb("shell", "am", "force-stop", APP)
    adb("shell", "am", "start", "-n", ACTIVITY)
    eventually(lambda: find("Synced"), "connected")
    tap("Go offline")
    eventually(lambda: find("Reconnect"), "offline")
    tap("Cue note", "content-desc", scroll=True)
    adb("shell", "input", "keyevent", "KEYCODE_MOVE_END")
    adb("shell", "input", "text", VALUE)
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    tap("Save note", scroll=True)
    if not find("1 queued"):
        adb("shell", "input", "swipe", str(width // 2), str(height * 4 // 5),
            str(width // 2), str(height // 4), "350")
    eventually(lambda: find("1 queued"), "durable local draft")
    assert board()["revision"] == first["revision"]
    adb("shell", "am", "force-stop", APP)
    adb("shell", "am", "start", "-n", ACTIVITY)
    eventually(lambda: find("Reconnect"), "offline preference after force-stop")
    tap("Reconnect")
    eventually(lambda: any(cue["id"] == cue_id and VALUE in cue["note"] for cue in board()["cues"]),
               "saved draft delivered after force-stop")
    assert board()["revision"] == first["revision"] + 1
    print("Android draft persisted offline across force-stop and produced one server revision.")
