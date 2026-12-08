"""Windows UIA sidecar for AI PC Bridge.

Protocol: newline-delimited UTF-8 JSON on stdin/stdout.
Request:  {"id": 1, "method": "ping", "params": {}}
Response: {"id": 1, "result": {...}} 或 {"id": 1, "error": {"code": "...", "message": "..."}}
All diagnostics go to stderr; stdout is reserved for protocol frames only.
"""

import ctypes
import ctypes.wintypes as wintypes
import io
import json
import os
import sys
import traceback

PROTOCOL_VERSION = "0.1.0"
MAX_NAME = 120
MAX_VALUE = 200
MAX_HANDLE_CACHE = 400

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
gdi32 = ctypes.windll.gdi32

# 显式声明指针宽度的原型，避免 x64 句柄被截断为 c_int 导致 OverflowError
user32.GetWindowDC.restype = wintypes.HDC
user32.GetWindowDC.argtypes = [wintypes.HWND]
user32.ReleaseDC.restype = ctypes.c_int
user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
user32.PrintWindow.restype = ctypes.c_bool
user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int32, ctypes.c_int32]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
gdi32.DeleteObject.restype = ctypes.c_bool
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
gdi32.DeleteDC.restype = ctypes.c_bool
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.GetDIBits.restype = ctypes.c_int
gdi32.GetDIBits.argtypes = [
    wintypes.HDC,
    wintypes.HBITMAP,
    wintypes.UINT,
    wintypes.UINT,
    ctypes.c_void_p,
    ctypes.c_void_p,
    wintypes.UINT,
]

try:
    try:
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    pass

try:
    import uiautomation as auto
except Exception as exc:  # pragma: no cover - depends on runtime env
    sys.stderr.write("failed to import uiautomation: %s\n" % exc)
    sys.stderr.write(
        "请先安装依赖：python -m pip install -r sidecars/win-uia/requirements.txt\n"
    )
    sys.exit(3)

try:
    from PIL import Image, ImageGrab
except Exception as exc:  # pragma: no cover
    sys.stderr.write("failed to import Pillow: %s\n" % exc)
    sys.exit(3)

auto.SetGlobalSearchTimeout(2)

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
SKIP_CLASSES = {
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
}
PATTERN_PROBES = (
    ("Invoke", "InvokePattern"),
    ("Value", "ValuePattern"),
    ("Toggle", "TogglePattern"),
    ("Selection", "SelectionPattern"),
    ("ExpandCollapse", "ExpandCollapsePattern"),
    ("Text", "TextPattern"),
)


class SidecarError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _process_name(pid):
    if not pid:
        return ""
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return ""
    try:
        size = wintypes.DWORD(1024)
        buffer = ctypes.create_unicode_buffer(1024)
        if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
            return os.path.basename(buffer.value)
    except Exception:
        return ""
    finally:
        kernel32.CloseHandle(handle)
    return ""


def _window_title(hwnd):
    length = user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buffer = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buffer, length + 1)
    return buffer.value


def _window_class(hwnd):
    buffer = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(hwnd, buffer, 256)
    return buffer.value


def _window_rect(hwnd):
    rect = wintypes.RECT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        return None
    width = rect.right - rect.left
    height = rect.bottom - rect.top
    if width <= 0 or height <= 0:
        return None
    return (rect.left, rect.top, width, height)


def _window_pid(hwnd):
    pid = wintypes.DWORD(0)
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return int(pid.value)


def _describe_window(hwnd):
    rect = _window_rect(hwnd)
    if rect is None:
        raise SidecarError("WINDOW_NOT_FOUND", "窗口不存在或没有可见区域：hwnd=%s" % hwnd)
    left, top, width, height = rect
    pid = _window_pid(hwnd)
    return {
        "hwnd": int(hwnd),
        "title": _window_title(hwnd),
        "className": _window_class(hwnd),
        "processId": pid,
        "processName": _process_name(pid),
        "x": left,
        "y": top,
        "width": width,
        "height": height,
    }


def _enum_windows():
    handles = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def callback(hwnd, _lparam):
        handles.append(int(hwnd))
        return True

    user32.EnumWindows(callback, 0)
    return handles


def list_windows(params):
    windows = []
    for hwnd in _enum_windows():
        if not user32.IsWindowVisible(hwnd):
            continue
        if _window_class(hwnd) in SKIP_CLASSES:
            continue
        title = _window_title(hwnd)
        if title.strip() == "":
            continue
        rect = _window_rect(hwnd)
        if rect is None:
            continue
        left, top, width, height = rect
        if left <= -30000 or top <= -30000:
            continue
        pid = _window_pid(hwnd)
        windows.append(
            {
                "hwnd": hwnd,
                "title": title[:MAX_NAME],
                "className": _window_class(hwnd),
                "processId": pid,
                "processName": _process_name(pid),
                "x": left,
                "y": top,
                "width": width,
                "height": height,
            }
        )
    windows.sort(key=lambda item: (item["processName"], item["title"]))
    return {"windows": windows}


def _get_pattern(control, name):
    try:
        pattern_id = getattr(auto.PatternId, name)
    except Exception:
        return None
    try:
        return control.GetPattern(pattern_id)
    except Exception:
        return None


def _patterns_of(control):
    patterns = []
    for label, pattern_name in PATTERN_PROBES:
        if _get_pattern(control, pattern_name) is not None:
            patterns.append(label)
    return patterns


def _rect_of(control):
    try:
        rect = control.BoundingRectangle
        return {
            "x": int(rect.left),
            "y": int(rect.top),
            "width": int(rect.right - rect.left),
            "height": int(rect.bottom - rect.top),
        }
    except Exception:
        return None


def _truncate(text, limit):
    text = "" if text is None else str(text)
    return text if len(text) <= limit else text[:limit] + "…"


def _control_value(control):
    pattern = _get_pattern(control, "ValuePattern")
    if pattern is None:
        return None
    try:
        return _truncate(pattern.Value, MAX_VALUE)
    except Exception:
        return None


def _control_info(handle, control):
    info = {
        "handle": handle,
        "name": _truncate(control.Name, MAX_NAME),
        "automationId": _truncate(control.AutomationId, MAX_NAME),
        "className": _truncate(control.ClassName, MAX_NAME),
        "controlType": _truncate(control.ControlTypeName, 40),
        "patterns": _patterns_of(control),
        "enabled": None,
        "offscreen": None,
        "rect": _rect_of(control),
    }
    try:
        info["enabled"] = bool(control.IsEnabled)
    except Exception:
        pass
    try:
        info["offscreen"] = bool(control.IsOffscreen)
    except Exception:
        pass
    value = _control_value(control)
    if value is not None:
        info["value"] = value
    return info


class HandleCache:
    def __init__(self):
        self._by_window = {}

    def reset(self, hwnd):
        self._by_window[hwnd] = {}

    def put(self, hwnd, handle, control):
        bucket = self._by_window.setdefault(hwnd, {})
        if len(bucket) >= MAX_HANDLE_CACHE:
            bucket.pop(next(iter(bucket)))
        bucket[handle] = control

    def get(self, hwnd, handle):
        control = self._by_window.get(hwnd, {}).get(handle)
        if control is None:
            raise SidecarError(
                "CONTROL_NOT_FOUND",
                "控件句柄 %s 不存在或已失效，请先调用 desktop_inspect_controls 重新获取" % handle,
            )
        return control


CACHE = HandleCache()


def inspect_controls(params):
    hwnd = int(params.get("hwnd", 0))
    if hwnd <= 0:
        raise SidecarError("INVALID_ARGUMENT", "hwnd 必须是正整数")
    max_depth = int(params.get("maxDepth", 4))
    max_nodes = int(params.get("maxNodes", 120))
    max_depth = max(1, min(max_depth, 8))
    max_nodes = max(1, min(max_nodes, 400))

    if not user32.IsWindow(hwnd):
        raise SidecarError("WINDOW_NOT_FOUND", "窗口不存在：hwnd=%s" % hwnd)
    try:
        root = auto.ControlFromHandle(hwnd)
    except Exception as exc:
        raise SidecarError("WINDOW_NOT_FOUND", "无法绑定窗口：%s" % exc)
    if root is None:
        raise SidecarError("WINDOW_NOT_FOUND", "无法绑定窗口：hwnd=%s" % hwnd)

    window = _describe_window(hwnd)
    CACHE.reset(hwnd)
    controls = []
    queue = [(root, 0)]
    truncated = False
    while queue:
        control, depth = queue.pop(0)
        if len(controls) >= max_nodes:
            truncated = True
            break
        handle = "c%d" % (len(controls) + 1)
        try:
            info = _control_info(handle, control)
        except Exception:
            continue
        controls.append(info)
        CACHE.put(hwnd, handle, control)
        if depth >= max_depth:
            continue
        try:
            children = control.GetChildren()
        except Exception:
            children = None
        if not children:
            continue
        for child in children:
            queue.append((child, depth + 1))

    return {
        "window": window,
        "controls": controls,
        "count": len(controls),
        "truncated": truncated,
        "maxDepth": max_depth,
        "maxNodes": max_nodes,
    }


def describe_control(params):
    hwnd = int(params.get("hwnd", 0))
    raw_handle = str(params.get("handle", ""))
    handle = raw_handle.lower()
    if hwnd <= 0:
        raise SidecarError("INVALID_ARGUMENT", "hwnd 必须是正整数")
    if not handle.startswith("c") or not handle[1:].isdigit():
        raise SidecarError("INVALID_ARGUMENT", "句柄形如 c1")
    control = CACHE.get(hwnd, handle)
    return {
        "window": _describe_window(hwnd),
        "control": _control_info(handle, control),
    }


def invoke_control(params):
    hwnd = int(params.get("hwnd", 0))
    handle = str(params.get("handle", "")).lower()
    action = str(params.get("action", "invoke")).lower()
    value = params.get("value")
    if hwnd <= 0:
        raise SidecarError("INVALID_ARGUMENT", "hwnd 必须是正整数")
    control = CACHE.get(hwnd, handle)
    window = _describe_window(hwnd)

    if action == "invoke":
        pattern = _get_pattern(control, "InvokePattern")
        if pattern is None:
            raise SidecarError("PATTERN_UNAVAILABLE", "该控件不支持 Invoke，请改用 set_value/toggle 或截图兜底")
        try:
            pattern.Invoke()
        except Exception as exc:
            raise SidecarError("UIA_ERROR", "Invoke 调用失败：%s" % exc)
    elif action == "set_value":
        if value is None:
            raise SidecarError("INVALID_ARGUMENT", "set_value 需要提供 value")
        pattern = _get_pattern(control, "ValuePattern")
        if pattern is None:
            raise SidecarError("PATTERN_UNAVAILABLE", "该控件不支持 Value.SetValue")
        try:
            if bool(pattern.IsReadOnly):
                raise SidecarError("PATTERN_UNAVAILABLE", "该控件的 Value 为只读")
            pattern.SetValue(str(value))
        except SidecarError:
            raise
        except Exception as exc:
            raise SidecarError("UIA_ERROR", "SetValue 调用失败：%s" % exc)
    elif action == "toggle":
        pattern = _get_pattern(control, "TogglePattern")
        if pattern is None:
            raise SidecarError("PATTERN_UNAVAILABLE", "该控件不支持 Toggle")
        try:
            pattern.Toggle()
        except Exception as exc:
            raise SidecarError("UIA_ERROR", "Toggle 调用失败：%s" % exc)
    else:
        raise SidecarError("INVALID_ARGUMENT", "不支持的 action：%s" % action)

    return {
        "window": window,
        "control": _control_info(handle, control),
        "action": action,
        "usedRealMouse": False,
    }


def _capture_with_printwindow(hwnd, width, height):
    hdc_window = user32.GetWindowDC(hwnd)
    if not hdc_window:
        return None
    hdc_mem = gdi32.CreateCompatibleDC(hdc_window)
    bitmap = gdi32.CreateCompatibleBitmap(hdc_window, width, height)
    previous = gdi32.SelectObject(hdc_mem, bitmap)
    try:
        ok = user32.PrintWindow(hwnd, hdc_mem, 2) or user32.PrintWindow(hwnd, hdc_mem, 0)
        if not ok:
            return None

        class BITMAPINFOHEADER(ctypes.Structure):
            _fields_ = [
                ("biSize", ctypes.c_uint32),
                ("biWidth", ctypes.c_int32),
                ("biHeight", ctypes.c_int32),
                ("biPlanes", ctypes.c_uint16),
                ("biBitCount", ctypes.c_uint16),
                ("biCompression", ctypes.c_uint32),
                ("biSizeImage", ctypes.c_uint32),
                ("biXPelsPerMeter", ctypes.c_int32),
                ("biYPelsPerMeter", ctypes.c_int32),
                ("biClrUsed", ctypes.c_uint32),
                ("biClrImportant", ctypes.c_uint32),
            ]

        class BITMAPINFO(ctypes.Structure):
            _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", ctypes.c_uint32 * 3)]

        info = BITMAPINFO()
        info.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        info.bmiHeader.biWidth = width
        info.bmiHeader.biHeight = -height
        info.bmiHeader.biPlanes = 1
        info.bmiHeader.biBitCount = 32
        info.bmiHeader.biCompression = 0
        buffer = ctypes.create_string_buffer(width * height * 4)
        copied = gdi32.GetDIBits(
            hdc_mem, bitmap, 0, height, ctypes.byref(buffer), ctypes.byref(info), 0
        )
        if not copied:
            return None
        return Image.frombuffer("RGBA", (width, height), buffer, "raw", "BGRA", 0, 1).copy()
    finally:
        gdi32.SelectObject(hdc_mem, previous)
        gdi32.DeleteObject(bitmap)
        gdi32.DeleteDC(hdc_mem)
        user32.ReleaseDC(hwnd, hdc_window)


def screenshot(params):
    hwnd = int(params.get("hwnd", 0))
    output = str(params.get("path", ""))
    max_width = int(params.get("maxWidth", 1024))
    max_width = max(200, min(max_width, 1920))
    if hwnd <= 0:
        raise SidecarError("INVALID_ARGUMENT", "hwnd 必须是正整数")
    if output.strip() == "" or not os.path.isabs(output):
        raise SidecarError("INVALID_ARGUMENT", "path 必须是绝对路径")
    window = _describe_window(hwnd)
    width, height = window["width"], window["height"]

    image = _capture_with_printwindow(hwnd, width, height)
    if image is None:
        try:
            image = ImageGrab.grab(
                bbox=(window["x"], window["y"], window["x"] + width, window["y"] + height),
                all_screens=True,
            )
        except Exception as exc:
            raise SidecarError("UIA_ERROR", "窗口截图失败：%s" % exc)

    if image.width > max_width:
        ratio = max_width / float(image.width)
        image = image.resize((max_width, max(1, int(image.height * ratio))), Image.LANCZOS)

    os.makedirs(os.path.dirname(output), exist_ok=True)
    image.save(output, format="PNG", optimize=True)
    return {
        "window": window,
        "path": output,
        "bytes": os.path.getsize(output),
        "width": image.width,
        "height": image.height,
        "usedRealMouse": False,
    }


def click_at(params):
    hwnd = int(params.get("hwnd", 0))
    x = int(params.get("x", -1))
    y = int(params.get("y", -1))
    if hwnd <= 0:
        raise SidecarError("INVALID_ARGUMENT", "hwnd 必须是正整数")
    window = _describe_window(hwnd)
    if x < 0 or y < 0 or x >= window["width"] or y >= window["height"]:
        raise SidecarError(
            "INVALID_ARGUMENT",
            "点击坐标 (%s, %s) 超出窗口区域 %sx%s" % (x, y, window["width"], window["height"]),
        )
    screen_x = window["x"] + x
    screen_y = window["y"] + y
    try:
        auto.Click(screen_x, screen_y)
    except Exception as exc:
        raise SidecarError("UIA_ERROR", "真实鼠标点击失败：%s" % exc)
    return {
        "window": window,
        "x": x,
        "y": y,
        "screenX": screen_x,
        "screenY": screen_y,
        "usedRealMouse": True,
    }


def close_window(params):
    hwnd = int(params.get("hwnd", 0))
    if hwnd <= 0:
        raise SidecarError("INVALID_ARGUMENT", "hwnd 必须是正整数")
    if not user32.IsWindow(hwnd):
        return {"hwnd": hwnd, "closed": False, "usedRealMouse": False}
    user32.PostMessageW(hwnd, 0x0010, 0, 0)
    return {"hwnd": hwnd, "closed": True, "usedRealMouse": False}


def ping(_params):
    return {"pid": os.getpid(), "version": PROTOCOL_VERSION, "platform": sys.platform}


METHODS = {
    "ping": ping,
    "list_windows": list_windows,
    "describe_window": lambda params: _describe_window(int(params.get("hwnd", 0))),
    "inspect_controls": inspect_controls,
    "describe_control": describe_control,
    "invoke_control": invoke_control,
    "screenshot": screenshot,
    "click_at": click_at,
    "close_window": close_window,
}


def _write(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    sys.stdin = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8", errors="replace")
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", newline="\n")
    sys.stderr.write("uia_bridge ready (pid=%s)\n" % os.getpid())
    sys.stderr.flush()
    for raw in sys.stdin:
        line = raw.strip()
        if line == "":
            continue
        request_id = None
        try:
            message = json.loads(line)
            request_id = message.get("id")
            method = message.get("method")
            params = message.get("params") or {}
            handler = METHODS.get(method)
            if handler is None:
                raise SidecarError("UNKNOWN_METHOD", "未知方法：%s" % method)
            result = handler(params)
            _write({"id": request_id, "result": result})
        except SidecarError as exc:
            _write({"id": request_id, "error": {"code": exc.code, "message": exc.message}})
        except json.JSONDecodeError as exc:
            _write({"id": request_id, "error": {"code": "INVALID_ARGUMENT", "message": "非法 JSON：%s" % exc}})
        except Exception as exc:  # pragma: no cover
            sys.stderr.write(traceback.format_exc())
            sys.stderr.flush()
            _write({"id": request_id, "error": {"code": "UIA_ERROR", "message": str(exc)}})


if __name__ == "__main__":
    main()
