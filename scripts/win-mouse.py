# 调试辅助：真实系统鼠标操作（SendInput），用于验证窗口穿透/命中链路
# 用法：
#   python win-mouse.py info                 打印光标位置、前台窗口、桌宠窗口矩形
#   python win-mouse.py move x y             绝对移动光标
#   python win-mouse.py click x y            移动到 (x,y) 后左键单击
import ctypes
import ctypes.wintypes as wt
import sys
import time

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

INPUT_MOUSE = 0
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN = 76, 77
SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN = 78, 79


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", wt.LONG), ("dy", wt.LONG), ("mouseData", wt.DWORD),
                ("dwFlags", wt.DWORD), ("time", wt.DWORD),
                ("dwExtraInfo", ctypes.POINTER(wt.ULONG))]


class _INPUTunion(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("union", _INPUTunion)]


def send(*events):
    arr = (INPUT * len(events))()
    for i, (flags, dx, dy) in enumerate(events):
        arr[i].type = INPUT_MOUSE
        arr[i].union.mi = MOUSEINPUT(dx, dy, 0, flags, 0, None)
    user32.SendInput(len(events), arr, ctypes.sizeof(INPUT))


def to_abs(x, y):
    vx = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    vy = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    vw = user32.GetSystemMetrics(SM_CXVIRTUALSCREEN)
    vh = user32.GetSystemMetrics(SM_CYVIRTUALSCREEN)
    ax = int(round((x - vx) * 65535 / max(1, vw - 1)))
    ay = int(round((y - vy) * 65535 / max(1, vh - 1)))
    return ax, ay


def move(x, y):
    ax, ay = to_abs(x, y)
    send((MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, ax, ay))


def window_title(hwnd):
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def info():
    pt = wt.POINT()
    user32.GetCursorPos(ctypes.byref(pt))
    fg = user32.GetForegroundWindow()
    print(f"cursor={pt.x},{pt.y}")
    print(f"foreground={fg} '{window_title(fg)}'")
    pids = {}
    for name in ("DesktopPet", "electron", "desktop-pet"):
        pass
    # 枚举所有可见顶层窗口，打印标题含 pet / 尺寸很小的窗口
    EnumProc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

    def cb(hwnd, _):
        if not user32.IsWindowVisible(hwnd):
            return True
        r = wt.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        w, h = r.right - r.left, r.bottom - r.top
        title = window_title(hwnd)
        pid = wt.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if w <= 400 and h <= 400 and w > 0 and h > 0:
            print(f"small-window hwnd={hwnd} pid={pid.value} rect=({r.left},{r.top})-({r.right},{r.bottom}) {w}x{h} title='{title}'")
        return True

    user32.EnumWindows(EnumProc(cb), 0)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "info"
    if cmd == "info":
        info()
    elif cmd == "move":
        x, y = int(sys.argv[2]), int(sys.argv[3])
        move(x, y)
        print(f"moved to {x},{y}")
    elif cmd == "click":
        x, y = int(sys.argv[2]), int(sys.argv[3])
        # 分几步移动，模拟真实鼠标轨迹（穿透转发依赖 mousemove）
        start = wt.POINT()
        user32.GetCursorPos(ctypes.byref(start))
        for i in range(1, 7):
            move(int(start.x + (x - start.x) * i / 6), int(start.y + (y - start.y) * i / 6))
            time.sleep(0.03)
        time.sleep(0.15)
        move(x, y)
        time.sleep(0.05)
        send((MOUSEEVENTF_LEFTDOWN, 0, 0))
        time.sleep(0.05)
        send((MOUSEEVENTF_LEFTUP, 0, 0))
        print(f"clicked {x},{y}")
    elif cmd == "drag":
        x1, y1, x2, y2 = (int(v) for v in sys.argv[2:6])
        move(x1, y1)
        time.sleep(0.15)
        send((MOUSEEVENTF_LEFTDOWN, 0, 0))
        time.sleep(0.08)
        for i in range(1, 9):
            move(int(x1 + (x2 - x1) * i / 8), int(y1 + (y2 - y1) * i / 8))
            time.sleep(0.04)
        time.sleep(0.1)
        send((MOUSEEVENTF_LEFTUP, 0, 0))
        print(f"dragged {x1},{y1} -> {x2},{y2}")
    elif cmd == "clickpet":
        # 自动找桌宠窗口（标题 desktop-pet 的小窗口），点角色本体中心
        found = []
        EnumProc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

        def cb(hwnd, _):
            if not user32.IsWindowVisible(hwnd):
                return True
            if window_title(hwnd) != "desktop-pet":
                return True
            r = wt.RECT()
            user32.GetWindowRect(hwnd, ctypes.byref(r))
            if 0 < (r.right - r.left) <= 400:
                found.append(r)
            return True

        user32.EnumWindows(EnumProc(cb), 0)
        if not found:
            print("no pet window")
            return
        r = found[0]
        w, h = r.right - r.left, r.bottom - r.top
        cx, cy = r.left + w // 2, r.bottom - h // 4
        print(f"pet rect=({r.left},{r.top})-({r.right},{r.bottom}) click=({cx},{cy})")
        move(cx, cy)
        time.sleep(0.35)
        move(cx, cy)
        time.sleep(0.05)
        send((MOUSEEVENTF_LEFTDOWN, 0, 0))
        time.sleep(0.05)
        send((MOUSEEVENTF_LEFTUP, 0, 0))
        print(f"clicked pet at {cx},{cy}")


main()
