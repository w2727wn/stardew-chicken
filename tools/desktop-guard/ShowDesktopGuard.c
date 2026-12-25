// ShowDesktopGuard：非置顶（取消置顶）模式下的「显示桌面」守护进程
//
// 背景：勾选「取消置顶」后，桌宠窗口处于普通层级；Win+D / 任务栏「显示桌面」会把桌面
// （Progman）抬到所有普通窗口之上，而 Electron 收不到 minimize/hide 等事件，桌宠就被桌面
// 盖住、看起来消失了。Windows 只允许 TOPMOST 窗口越过被抬起的桌面，所以这里在检测到
// 「桌面被抬起」时临时把桌宠提为 TOPMOST；用户离开显示桌面（前台不再是 Progman/WorkerW）
// 后立刻恢复非置顶，并把桌宠插到前台窗口之后，保持「只在桌面上层，能被任意窗口遮挡」。
//
// 用法：ShowDesktopGuard.exe 0x<HWND> [logFile]
// 生命周期：由主进程在非置顶模式下启动；窗口销毁/进程退出后自行结束。
#include <windows.h>
#include <shellapi.h>
#include <stdio.h>

static HWND g_pet = NULL;
static BOOL g_tempTop = FALSE;
static DWORD g_leftDesktopAt = 0;

static void log_line(const wchar_t *path, const wchar_t *msg) {
  if (!path || !path[0]) return;
  FILE *f = _wfopen(path, L"a, ccs=UTF-8");
  if (!f) return;
  fwprintf(f, L"[guard] %ls\n", msg);
  fclose(f);
}

static int z_index(HWND target) {
  int i = 0;
  for (HWND h = GetTopWindow(NULL); h; h = GetWindow(h, GW_HWNDNEXT), ++i) {
    if (h == target) return i;
  }
  return -1;
}

// 前台是否是桌面（显示桌面状态 / 点了桌面空白处）
static BOOL desktop_is_foreground(void) {
  HWND fg = GetForegroundWindow();
  if (!fg) return FALSE;
  wchar_t cls[64] = {0};
  GetClassNameW(fg, cls, 64);
  return wcscmp(cls, L"Progman") == 0 || wcscmp(cls, L"WorkerW") == 0;
}

static void restore_below_foreground(void) {
  if (!g_pet || !IsWindow(g_pet)) return;
  // 先退回普通层级
  SetWindowPos(g_pet, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  // 插到当前前台窗口之后（z 序更低），保证「取消置顶」时不会反过来盖住刚激活的窗口
  HWND fg = GetForegroundWindow();
  if (fg && fg != g_pet && IsWindow(fg) && !(GetWindowLongPtrW(fg, GWL_EXSTYLE) & WS_EX_TOPMOST)) {
    SetWindowPos(g_pet, fg, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  }
}

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE hPrev, PWSTR cmdLine, int nShow) {
  (void)hInst; (void)hPrev; (void)cmdLine; (void)nShow;
  int argc = 0;
  LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (!argv || argc < 2) return 1;
  unsigned long long raw = _wcstoui64(argv[1], NULL, 16);
  g_pet = (HWND)(ULONG_PTR)raw;
  const wchar_t *logPath = argc >= 3 ? argv[2] : NULL;
  LocalFree(argv);
  if (!g_pet || !IsWindow(g_pet)) return 1;

  wchar_t buf[128];
  wsprintfW(buf, L"started for hwnd=%p", g_pet);
  log_line(logPath, buf);

  for (;;) {
    Sleep(100);
    if (!IsWindow(g_pet)) { log_line(logPath, L"window gone, exit"); break; }

    // 隐藏/最小化（托盘「显示/隐藏」等）时不干预，但临时置顶状态要清掉，避免重新显示后盖住别的窗口
    if (!IsWindowVisible(g_pet) || IsIconic(g_pet)) {
      if (g_tempTop) {
        SetWindowPos(g_pet, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        g_tempTop = FALSE;
        g_leftDesktopAt = 0;
        log_line(logPath, L"hidden while temp top -> reset not topmost");
      }
      continue;
    }

    HWND progman = FindWindowW(L"Progman", L"Program Manager");

    if (!g_tempTop) {
      int zp = progman ? z_index(progman) : -1;
      int zpet = z_index(g_pet);
      BOOL raised = progman && IsWindowVisible(progman) && zp >= 0 && zpet >= 0 && zp < zpet && desktop_is_foreground();
      if (raised) {
        SetWindowPos(g_pet, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        g_tempTop = TRUE;
        g_leftDesktopAt = 0;
        wsprintfW(buf, L"show desktop detected (zProg=%d zPet=%d) -> temp topmost", zp, zpet);
        log_line(logPath, buf);
      }
      continue;
    }

    // 已临时置顶：等待离开显示桌面
    if (desktop_is_foreground()) {
      g_leftDesktopAt = 0;
      continue;
    }
    if (g_leftDesktopAt == 0) {
      g_leftDesktopAt = GetTickCount();
      continue;
    }
    if (GetTickCount() - g_leftDesktopAt < 300) continue;

    restore_below_foreground();
    g_tempTop = FALSE;
    g_leftDesktopAt = 0;
    log_line(logPath, L"left show desktop -> restore not topmost below foreground");
  }
  return 0;
}
