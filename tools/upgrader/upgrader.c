// Stardew Chicken 升级工具
// 用途：给已安装旧版（1.0.0，无自动更新）的电脑做一次性升级：
//   检测已安装版本 -> 从 GitHub Releases 拉取最新版 -> 校验 SHA512 -> 静默覆盖安装
// 用户配置保存在 %APPDATA%\Stardew Chicken\pet-config.json，本工具不会触碰
#define UNICODE
#define _UNICODE
#define _WIN32_WINNT 0x0601
#define WINVER 0x0601

#include <windows.h>
#include <commctrl.h>
#include <shellapi.h>
#include <winhttp.h>
#include <bcrypt.h>
#include <shlwapi.h>
#include <winver.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define ID_BTN 101
#define WM_APP_STATUS   (WM_APP + 1)
#define WM_APP_PROGRESS (WM_APP + 2)

enum {
  MODE_CHECKING = 0,
  MODE_LATEST,
  MODE_READY,
  MODE_BUSY,
  MODE_DONE,
  MODE_ERROR
};

static HWND g_hwnd = NULL;
static HWND g_status = NULL;
static HWND g_progress = NULL;
static HWND g_btn = NULL;
static HWND g_lbl_cur = NULL;
static HWND g_lbl_latest = NULL;

static wchar_t g_installDir[MAX_PATH] = L"";
static wchar_t g_curVer[64] = L"";
static wchar_t g_latestVer[64] = L"";
static wchar_t g_assetName[256] = L"";
static char    g_sha512[256] = "";
static wchar_t g_statusText[512] = L"";
static volatile LONG g_mode = MODE_CHECKING;
static volatile LONG g_workerRunning = 0;
static BOOL g_autoMode = FALSE;
static wchar_t g_localSetup[MAX_PATH] = L"";

static void set_err(wchar_t *buf, size_t cap, const wchar_t *msg) {
  if (buf && cap) wcsncpy(buf, msg, cap - 1), buf[cap - 1] = 0;
}

static void set_mode(LONG mode, const wchar_t *text) {
  g_mode = mode;
  if (text) {
    wcsncpy(g_statusText, text, 511);
    g_statusText[511] = 0;
  }
  if (g_hwnd) PostMessageW(g_hwnd, WM_APP_STATUS, 0, 0);
}

// ---------- 版本比较 ----------
static int cmp_ver(const wchar_t *a, const wchar_t *b) {
  while (*a || *b) {
    long va = 0, vb = 0;
    while (*a >= L'0' && *a <= L'9') { va = va * 10 + (*a - L'0'); a++; }
    while (*b >= L'0' && *b <= L'9') { vb = vb * 10 + (*b - L'0'); b++; }
    if (va != vb) return va < vb ? -1 : 1;
    while (*a && *a != L'.') a++;
    while (*b && *b != L'.') b++;
    if (*a == L'.') a++;
    if (*b == L'.') b++;
  }
  return 0;
}

// ---------- base64 ----------
static void b64_encode(const unsigned char *in, size_t n, char *out) {
  static const char *T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t i = 0, o = 0;
  while (i + 3 <= n) {
    unsigned v = ((unsigned)in[i] << 16) | ((unsigned)in[i + 1] << 8) | in[i + 2];
    out[o++] = T[(v >> 18) & 63]; out[o++] = T[(v >> 12) & 63];
    out[o++] = T[(v >> 6) & 63];  out[o++] = T[v & 63];
    i += 3;
  }
  if (i + 1 == n) {
    unsigned v = (unsigned)in[i] << 16;
    out[o++] = T[(v >> 18) & 63]; out[o++] = T[(v >> 12) & 63];
    out[o++] = '='; out[o++] = '=';
  } else if (i + 2 == n) {
    unsigned v = ((unsigned)in[i] << 16) | ((unsigned)in[i + 1] << 8);
    out[o++] = T[(v >> 18) & 63]; out[o++] = T[(v >> 12) & 63];
    out[o++] = T[(v >> 6) & 63]; out[o++] = '=';
  }
  out[o] = 0;
}

static BOOL sha512_file_b64(const wchar_t *path, char *out, size_t cap) {
  HANDLE hf = INVALID_HANDLE_VALUE;
  BCRYPT_ALG_HANDLE hAlg = NULL;
  BCRYPT_HASH_HANDLE hHash = NULL;
  unsigned char hash[64];
  BOOL ok = FALSE;
  DWORD rd = 0;
  unsigned char buf[65536];

  hf = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hf == INVALID_HANDLE_VALUE) return FALSE;
  if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA512_ALGORITHM, NULL, 0) != 0) goto done;
  if (BCryptCreateHash(hAlg, &hHash, NULL, 0, NULL, 0, 0) != 0) goto done;
  while (ReadFile(hf, buf, sizeof(buf), &rd, NULL) && rd > 0) {
    if (BCryptHashData(hHash, buf, rd, 0) != 0) goto done;
  }
  if (BCryptFinishHash(hHash, hash, sizeof(hash), 0) != 0) goto done;
  if (cap < 100) goto done;
  b64_encode(hash, sizeof(hash), out);
  ok = TRUE;
done:
  if (hHash) BCryptDestroyHash(hHash);
  if (hAlg) BCryptCloseAlgorithmProvider(hAlg, 0);
  if (hf != INVALID_HANDLE_VALUE) CloseHandle(hf);
  return ok;
}

// ---------- HTTP 下载（跟随重定向） ----------
static BOOL http_download(const wchar_t *host, const wchar_t *path, const wchar_t *savePath,
                          char **memOut, DWORD *memLenOut, BOOL reportProgress,
                          wchar_t *err, size_t errCap) {
  BOOL ok = FALSE;
  HINTERNET hSession = NULL, hConnect = NULL, hReq = NULL;
  HANDLE hFile = INVALID_HANDLE_VALUE;
  char *mem = NULL;
  DWORD memLen = 0, memCap = 0;
  unsigned long long total = 0, received = 0;

  if (memOut) *memOut = NULL;
  if (memLenOut) *memLenOut = 0;

  hSession = WinHttpOpen(L"StardewChickenUpdater/1.0", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                         WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!hSession) { set_err(err, errCap, L"无法初始化网络组件"); goto done; }

  {
    DWORD prot = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2;
    WinHttpSetOption(hSession, WINHTTP_OPTION_SECURE_PROTOCOLS, &prot, sizeof(prot));
  }

  hConnect = WinHttpConnect(hSession, host, INTERNET_DEFAULT_HTTPS_PORT, 0);
  if (!hConnect) { set_err(err, errCap, L"无法连接更新服务器"); goto done; }

  hReq = WinHttpOpenRequest(hConnect, L"GET", path, NULL, WINHTTP_NO_REFERER,
                            WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
  if (!hReq) { set_err(err, errCap, L"无法创建下载请求"); goto done; }

  {
    DWORD redir = WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS;
    WinHttpSetOption(hReq, WINHTTP_OPTION_REDIRECT_POLICY, &redir, sizeof(redir));
  }
  WinHttpAddRequestHeaders(hReq, L"Accept-Encoding: identity\r\n", -1L,
                           WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE);

  if (!WinHttpSendRequest(hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0,
                          WINHTTP_NO_REQUEST_DATA, 0, 0, 0)) {
    set_err(err, errCap, L"网络请求发送失败");
    goto done;
  }
  if (!WinHttpReceiveResponse(hReq, NULL)) {
    set_err(err, errCap, L"服务器无响应");
    goto done;
  }

  {
    DWORD status = 0, slen = sizeof(status);
    WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &status, &slen, WINHTTP_NO_HEADER_INDEX);
    if (status != 200) {
      wsprintfW(err, L"服务器返回 %lu", (unsigned long)status);
      goto done;
    }
  }

  {
    wchar_t clen[64] = L"";
    DWORD csz = sizeof(clen);
    if (WinHttpQueryHeaders(hReq, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_HEADER_NAME_BY_INDEX,
                            clen, &csz, WINHTTP_NO_HEADER_INDEX)) {
      total = _wtoi64(clen);
    }
  }

  if (savePath) {
    hFile = CreateFileW(savePath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) { set_err(err, errCap, L"无法写入临时文件"); goto done; }
  } else {
    memCap = 4096;
    mem = (char *)malloc(memCap);
    if (!mem) { set_err(err, errCap, L"内存不足"); goto done; }
  }

  for (;;) {
    char buf[65536];
    DWORD got = 0;
    if (!WinHttpReadData(hReq, buf, sizeof(buf), &got)) {
      set_err(err, errCap, L"下载中断");
      goto done;
    }
    if (got == 0) break;

    if (savePath) {
      DWORD wr = 0;
      if (!WriteFile(hFile, buf, got, &wr, NULL) || wr != got) {
        set_err(err, errCap, L"写入文件失败");
        goto done;
      }
    } else {
      if (memLen + got + 1 > memCap) {
        DWORD ncap = memCap * 2 + got;
        char *nm = (char *)realloc(mem, ncap);
        if (!nm) { set_err(err, errCap, L"内存不足"); goto done; }
        mem = nm; memCap = ncap;
      }
      memcpy(mem + memLen, buf, got);
      memLen += got;
    }

    received += got;
    if (reportProgress && total > 0) {
      int pct = (int)(received * 100 / total);
      if (g_hwnd) PostMessageW(g_hwnd, WM_APP_PROGRESS, (WPARAM)pct, 0);
    }
  }

  if (savePath) {
    if (total > 0 && received != total) { set_err(err, errCap, L"下载不完整"); goto done; }
  } else {
    mem[memLen] = 0;
    if (memOut) *memOut = mem;
    if (memLenOut) *memLenOut = memLen;
    mem = NULL;
  }
  ok = TRUE;

done:
  if (mem) free(mem);
  if (hFile != INVALID_HANDLE_VALUE) CloseHandle(hFile);
  if (hReq) WinHttpCloseHandle(hReq);
  if (hConnect) WinHttpCloseHandle(hConnect);
  if (hSession) WinHttpCloseHandle(hSession);
  return ok;
}

// ---------- 解析 latest.yml（顶层无缩进的键） ----------
typedef struct {
  wchar_t version[64];
  wchar_t path[256];
  char sha512[200];
  long long size;
} UpdateInfo;

static BOOL parse_latest_yml(char *text, UpdateInfo *out) {
  char *p = text;
  memset(out, 0, sizeof(*out));
  while (p && *p) {
    char *nl = strchr(p, '\n');
    if (nl) *nl = 0;
    size_t len = strlen(p);
    while (len > 0 && (p[len - 1] == '\r' || p[len - 1] == ' ')) p[--len] = 0;
    if (strncmp(p, "version:", 8) == 0) {
      const char *v = p + 8;
      while (*v == ' ' || *v == '"' || *v == '\'') v++;
      MultiByteToWideChar(CP_UTF8, 0, v, -1, out->version, 64);
      wchar_t *e = out->version + wcslen(out->version);
      while (e > out->version && (e[-1] == L'"' || e[-1] == L'\'' || e[-1] == L' ' || e[-1] == L'\r')) *--e = 0;
    } else if (strncmp(p, "path:", 5) == 0) {
      const char *v = p + 5;
      while (*v == ' ' || *v == '"' || *v == '\'') v++;
      MultiByteToWideChar(CP_UTF8, 0, v, -1, out->path, 256);
      wchar_t *e = out->path + wcslen(out->path);
      while (e > out->path && (e[-1] == L'"' || e[-1] == L'\'' || e[-1] == L' ' || e[-1] == L'\r')) *--e = 0;
    } else if (strncmp(p, "sha512:", 7) == 0) {
      const char *v = p + 7;
      while (*v == ' ' || *v == '"' || *v == '\'') v++;
      strncpy(out->sha512, v, sizeof(out->sha512) - 1);
      out->sha512[sizeof(out->sha512) - 1] = 0;
      char *e = out->sha512 + strlen(out->sha512);
      while (e > out->sha512 && (e[-1] == '"' || e[-1] == '\'' || e[-1] == ' ' || e[-1] == '\r')) *--e = 0;
    } else if (strncmp(p, "size:", 5) == 0) {
      out->size = atoll(p + 5);
    }
    p = nl ? nl + 1 : NULL;
  }
  return out->version[0] && out->path[0] && out->sha512[0];
}

// ---------- 检测已安装版本 ----------
static void trim_slash(wchar_t *s) {
  size_t n = wcslen(s);
  while (n > 0 && (s[n - 1] == L'\\' || s[n - 1] == L'/')) s[--n] = 0;
}

static void file_version(const wchar_t *exe, wchar_t *ver, size_t cap) {
  DWORD dummy = 0;
  DWORD sz = GetFileVersionInfoSizeW(exe, &dummy);
  if (!sz) return;
  void *data = malloc(sz);
  if (!data) return;
  if (GetFileVersionInfoW(exe, 0, sz, data)) {
    VS_FIXEDFILEINFO *ffi = NULL;
    UINT len = 0;
    if (VerQueryValueW(data, L"\\", (LPVOID *)&ffi, &len) && ffi) {
      wsprintfW(ver, L"%u.%u.%u", (unsigned)HIWORD(ffi->dwProductVersionMS),
                (unsigned)LOWORD(ffi->dwProductVersionMS),
                (unsigned)HIWORD(ffi->dwProductVersionLS));
    }
  }
  free(data);
}

static BOOL query_uninstall(HKEY root, const wchar_t *sub, DWORD extraFlags) {
  HKEY hk = NULL;
  if (RegOpenKeyExW(root, sub, 0, KEY_READ | extraFlags, &hk) != ERROR_SUCCESS) return FALSE;
  for (DWORD i = 0;; i++) {
    wchar_t name[256];
    DWORD nl = 256;
    if (RegEnumKeyExW(hk, i, name, &nl, NULL, NULL, NULL, NULL) != ERROR_SUCCESS) break;
    HKEY sk = NULL;
    if (RegOpenKeyExW(hk, name, 0, KEY_READ, &sk) != ERROR_SUCCESS) continue;

    wchar_t disp[512] = L"";
    DWORD sz = sizeof(disp), type = 0;
    BOOL hit = FALSE;
    if (RegQueryValueExW(sk, L"DisplayName", NULL, &type, (LPBYTE)disp, &sz) == ERROR_SUCCESS && type == REG_SZ) {
      if (wcsstr(disp, L"Stardew Chicken")) hit = TRUE;
    }
    if (hit) {
      wchar_t ver[64] = L"", loc[MAX_PATH] = L"";
      sz = sizeof(ver); type = 0;
      if (RegQueryValueExW(sk, L"DisplayVersion", NULL, &type, (LPBYTE)ver, &sz) == ERROR_SUCCESS && type == REG_SZ)
        wcsncpy(g_curVer, ver, 63);
      sz = sizeof(loc); type = 0;
      if (RegQueryValueExW(sk, L"InstallLocation", NULL, &type, (LPBYTE)loc, &sz) == ERROR_SUCCESS && type == REG_SZ) {
        wcsncpy(g_installDir, loc, MAX_PATH - 1);
        trim_slash(g_installDir);
      }
      if (!g_installDir[0]) {
        // 辅助安装器不一定写 InstallLocation：从 UninstallString 的 exe 路径反推目录
        wchar_t un[MAX_PATH * 2] = L"";
        sz = sizeof(un); type = 0;
        if (RegQueryValueExW(sk, L"UninstallString", NULL, &type, (LPBYTE)un, &sz) == ERROR_SUCCESS && type == REG_SZ) {
          wchar_t *p = un;
          while (*p == L' ' || *p == L'"') p++;
          wchar_t *q = p;
          while (*q && *q != L'"') q++;
          *q = 0;
          wchar_t *slash = wcsrchr(p, L'\\');
          if (slash) {
            *slash = 0;
            wcsncpy(g_installDir, p, MAX_PATH - 1);
          }
        }
      }
      RegCloseKey(sk);
      RegCloseKey(hk);
      return TRUE;
    }
    RegCloseKey(sk);
  }
  RegCloseKey(hk);
  return FALSE;
}

static void detect_install(void) {
  BOOL found = query_uninstall(HKEY_CURRENT_USER,
    L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", 0);
  if (!found) {
    found = query_uninstall(HKEY_LOCAL_MACHINE,
      L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", KEY_WOW64_64KEY);
  }
  if (!found) found = query_uninstall(HKEY_LOCAL_MACHINE,
    L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", KEY_WOW64_32KEY);

  if (!g_installDir[0]) {
    wchar_t local[MAX_PATH];
    if (GetEnvironmentVariableW(L"LOCALAPPDATA", local, MAX_PATH)) {
      wsprintfW(g_installDir, L"%s\\Programs\\Stardew Chicken", local);
      wchar_t exe[MAX_PATH];
      wsprintfW(exe, L"%s\\Stardew Chicken.exe", g_installDir);
      if (!PathFileExistsW(exe)) g_installDir[0] = 0;
    }
  }
  if (!g_curVer[0] && g_installDir[0]) {
    wchar_t exe[MAX_PATH];
    wsprintfW(exe, L"%s\\Stardew Chicken.exe", g_installDir);
    file_version(exe, g_curVer, 64);
  }
  if (!g_installDir[0]) g_curVer[0] = 0;
}

// ---------- 关闭旧进程 / 运行安装器 ----------
static void kill_running(void) {
  wchar_t cmd[] = L"taskkill /F /IM \"Stardew Chicken.exe\"";
  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  memset(&si, 0, sizeof(si));
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;
  memset(&pi, 0, sizeof(pi));
  if (CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
    WaitForSingleObject(pi.hProcess, 5000);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
  }
  Sleep(400);
}

static BOOL run_installer(const wchar_t *exePath, const wchar_t *installDir, DWORD *exitCode) {
  wchar_t cmd[2048];
  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  DWORD code = 1;

  // NSIS 的 /D= 不能带引号，含空格路径会被 StdUtils.GetParameter 截断
  // （Stardew Chicken → Stardew），所以不传 /D：
  // 安装器会从 HKCU\Software\<guid>\InstallLocation 自动沿用原安装目录
  (void)installDir;
  wsprintfW(cmd, L"\"%s\" --updated /S --force-run", exePath);

  memset(&si, 0, sizeof(si));
  si.cb = sizeof(si);
  memset(&pi, 0, sizeof(pi));
  if (!CreateProcessW(exePath, cmd, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) return FALSE;

  if (WaitForSingleObject(pi.hProcess, 180000) == WAIT_TIMEOUT) {
    TerminateProcess(pi.hProcess, 1);
    code = 2;
  } else {
    GetExitCodeProcess(pi.hProcess, &code);
  }
  CloseHandle(pi.hProcess);
  CloseHandle(pi.hThread);
  if (exitCode) *exitCode = code;
  return TRUE;
}

// ---------- 工作线程 ----------
static void start_worker(DWORD (WINAPI *fn)(LPVOID)) {
  if (InterlockedCompareExchange(&g_workerRunning, 1, 0) != 0) return;
  if (!CreateThread(NULL, 0, fn, NULL, 0, NULL)) {
    InterlockedExchange(&g_workerRunning, 0);
  }
}

static DWORD WINAPI worker_update(LPVOID lp);

static DWORD WINAPI worker_check(LPVOID lp) {
  (void)lp;
  wchar_t err[256] = L"";
  char *yml = NULL;
  DWORD ymlLen = 0;
  UpdateInfo info;

  set_mode(MODE_CHECKING, L"正在检查最新版本…");

  if (!http_download(L"github.com",
                     L"/w2727wn/stardew-chicken/releases/latest/download/latest.yml",
                     NULL, &yml, &ymlLen, FALSE, err, 256)) {
    wchar_t msg[400];
    wsprintfW(msg, L"检查更新失败：%s", err);
    set_mode(MODE_ERROR, msg);
    InterlockedExchange(&g_workerRunning, 0);
    return 0;
  }

  if (!parse_latest_yml(yml, &info)) {
    free(yml);
    set_mode(MODE_ERROR, L"更新清单格式异常");
    InterlockedExchange(&g_workerRunning, 0);
    return 0;
  }
  free(yml);

  wcsncpy(g_latestVer, info.version, 63);
  g_latestVer[63] = 0;
  wcsncpy(g_assetName, info.path, 255);
  g_assetName[255] = 0;
  strncpy(g_sha512, info.sha512, sizeof(g_sha512) - 1);
  g_sha512[sizeof(g_sha512) - 1] = 0;

  if (g_curVer[0] && cmp_ver(g_latestVer, g_curVer) > 0) {
    wchar_t msg[300];
    wsprintfW(msg, L"发现新版本 %s，点击「立即更新」开始。", g_latestVer);
    set_mode(MODE_READY, msg);
  } else if (!g_curVer[0]) {
    set_mode(MODE_READY, L"未检测到已安装版本，点击「立即更新」可直接安装最新版。");
  } else {
    set_mode(MODE_LATEST, L"已经是最新版本。");
  }

  InterlockedExchange(&g_workerRunning, 0);
  // --auto：检测到新版本后不等待点击，直接进入下载安装
  if (g_autoMode && g_mode == MODE_READY) start_worker(worker_update);
  return 0;
}

static DWORD WINAPI worker_update(LPVOID lp) {
  (void)lp;
  wchar_t err[256] = L"";
  wchar_t tmpDir[MAX_PATH] = L"";
  wchar_t setupPath[MAX_PATH] = L"";
  wchar_t url[512] = L"";
  char hash[200] = "";
  BOOL downloaded = FALSE;

  if (!g_latestVer[0] || !g_assetName[0]) {
    set_mode(MODE_ERROR, L"尚未获取到版本信息，请先检查更新。");
    InterlockedExchange(&g_workerRunning, 0);
    return 0;
  }

  if (g_localSetup[0]) {
    // --local：跳过下载，直接用本地安装包（仍做 sha512 校验）
    wcsncpy(setupPath, g_localSetup, MAX_PATH - 1);
    set_mode(MODE_BUSY, L"使用本地安装包…");
  } else {
    GetTempPathW(MAX_PATH, tmpDir);
    wsprintfW(setupPath, L"%sStardewChicken-Setup-%s.exe", tmpDir, g_latestVer);
    wsprintfW(url, L"/w2727wn/stardew-chicken/releases/latest/download/%s", g_assetName);

    set_mode(MODE_BUSY, L"正在下载安装包…");
    if (g_hwnd) PostMessageW(g_hwnd, WM_APP_PROGRESS, 0, 0);

    if (!http_download(L"github.com", url, setupPath, NULL, NULL, TRUE, err, 256)) {
      wchar_t msg[400];
      wsprintfW(msg, L"下载失败：%s", err);
      set_mode(MODE_ERROR, msg);
      InterlockedExchange(&g_workerRunning, 0);
      return 0;
    }
    downloaded = TRUE;
  }

  set_mode(MODE_BUSY, L"正在校验安装包…");
  if (!sha512_file_b64(setupPath, hash, sizeof(hash)) || _stricmp(hash, g_sha512) != 0) {
    if (downloaded) DeleteFileW(setupPath);
    set_mode(MODE_ERROR, L"安装包校验失败，请重试。");
    InterlockedExchange(&g_workerRunning, 0);
    return 0;
  }

  set_mode(MODE_BUSY, L"正在关闭旧版本…");
  kill_running();

  set_mode(MODE_BUSY, L"正在安装新版本…");
  DWORD code = 1;
  if (!run_installer(setupPath, g_installDir, &code)) {
    set_mode(MODE_ERROR, L"无法启动安装程序。");
    InterlockedExchange(&g_workerRunning, 0);
    return 0;
  }
  if (downloaded) DeleteFileW(setupPath);

  if (code == 0) {
    // 安装后版本已变，刷新当前版本显示
    wcsncpy(g_curVer, g_latestVer, 63);
    set_mode(MODE_DONE, L"更新完成，已启动新版本。");
  } else {
    wchar_t msg[300];
    wsprintfW(msg, L"安装程序退出码 %lu，更新可能未完成。", (unsigned long)code);
    set_mode(MODE_ERROR, msg);
  }

  InterlockedExchange(&g_workerRunning, 0);
  return 0;
}

// ---------- 界面 ----------
static HFONT make_font(int px, BOOL bold) {
  return CreateFontW(-px, 0, 0, 0, bold ? FW_SEMIBOLD : FW_NORMAL, FALSE, FALSE, FALSE,
                     DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                     CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_DONTCARE, L"Microsoft YaHei UI");
}

static void refresh_ui(void) {
  wchar_t buf[512];
  if (g_status) SetWindowTextW(g_status, g_statusText);

  if (g_lbl_latest) {
    if (g_latestVer[0]) wsprintfW(buf, L"最新版本：%s", g_latestVer);
    else wsprintfW(buf, L"最新版本：—");
    SetWindowTextW(g_lbl_latest, buf);
  }
  if (!g_btn) return;

  LONG m = g_mode;
  if (m == MODE_CHECKING) {
    SetWindowTextW(g_btn, L"检查中…");
    EnableWindow(g_btn, FALSE);
  } else if (m == MODE_READY) {
    SetWindowTextW(g_btn, L"立即更新");
    EnableWindow(g_btn, TRUE);
  } else if (m == MODE_BUSY) {
    SetWindowTextW(g_btn, L"更新中…");
    EnableWindow(g_btn, FALSE);
  } else if (m == MODE_DONE) {
    SetWindowTextW(g_btn, L"关闭");
    EnableWindow(g_btn, TRUE);
  } else if (m == MODE_ERROR) {
    SetWindowTextW(g_btn, L"重试");
    EnableWindow(g_btn, TRUE);
  } else {
    SetWindowTextW(g_btn, L"重新检查");
    EnableWindow(g_btn, TRUE);
  }
}

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_CREATE: {
      HFONT f = make_font(13, FALSE);
      HFONT fb = make_font(19, TRUE);
      HFONT fs = make_font(12, FALSE);
      wchar_t buf[256];

      HWND title = CreateWindowExW(0, L"STATIC", L"Stardew Chicken 更新工具",
                                   WS_CHILD | WS_VISIBLE | SS_LEFT, 24, 18, 412, 32,
                                   hwnd, NULL, NULL, NULL);
      SendMessageW(title, WM_SETFONT, (WPARAM)fb, TRUE);

      wsprintfW(buf, L"已安装版本：%s", g_curVer[0] ? g_curVer : L"未检测到");
      g_lbl_cur = CreateWindowExW(0, L"STATIC", buf, WS_CHILD | WS_VISIBLE | SS_LEFT,
                                  24, 66, 412, 22, hwnd, NULL, NULL, NULL);
      SendMessageW(g_lbl_cur, WM_SETFONT, (WPARAM)f, TRUE);

      g_lbl_latest = CreateWindowExW(0, L"STATIC", L"最新版本：—", WS_CHILD | WS_VISIBLE | SS_LEFT,
                                     24, 92, 412, 22, hwnd, NULL, NULL, NULL);
      SendMessageW(g_lbl_latest, WM_SETFONT, (WPARAM)f, TRUE);

      g_status = CreateWindowExW(0, L"STATIC", L"准备检查更新…", WS_CHILD | WS_VISIBLE | SS_LEFT,
                                 24, 126, 412, 44, hwnd, NULL, NULL, NULL);
      SendMessageW(g_status, WM_SETFONT, (WPARAM)fs, TRUE);

      g_progress = CreateWindowExW(0, PROGRESS_CLASSW, NULL, WS_CHILD | WS_VISIBLE,
                                   24, 186, 412, 16, hwnd, NULL, NULL, NULL);
      SendMessageW(g_progress, PBM_SETRANGE32, 0, 100);
      SendMessageW(g_progress, PBM_SETPOS, 0, 0);

      g_btn = CreateWindowExW(0, L"BUTTON", L"检查更新",
                              WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
                              324, 222, 112, 34, hwnd, (HMENU)ID_BTN, NULL, NULL);
      SendMessageW(g_btn, WM_SETFONT, (WPARAM)f, TRUE);

      start_worker(worker_check);
      refresh_ui();
      return 0;
    }

    case WM_COMMAND:
      if (LOWORD(wParam) == ID_BTN) {
        if (g_mode == MODE_READY) start_worker(worker_update);
        else if (g_mode == MODE_DONE) PostMessageW(hwnd, WM_CLOSE, 0, 0);
        else if (g_mode != MODE_BUSY && g_mode != MODE_CHECKING) start_worker(worker_check);
      }
      return 0;

    case WM_APP_PROGRESS:
      if (g_progress) SendMessageW(g_progress, PBM_SETPOS, (WPARAM)(wParam & 100), 0);
      if (g_status && g_mode == MODE_BUSY) {
        wchar_t buf[128];
        wsprintfW(buf, L"正在下载安装包… %d%%", (int)wParam);
        SetWindowTextW(g_status, buf);
      }
      return 0;

    case WM_APP_STATUS:
      refresh_ui();
      if (g_progress && g_mode != MODE_BUSY) SendMessageW(g_progress, PBM_SETPOS, 0, 0);
      return 0;

    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE hPrev, PWSTR cmdLine, int nShow) {
  (void)hPrev; (void)nShow; (void)cmdLine;
  {
    int argc = 0;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    for (int i = 1; argv && i < argc; i++) {
      if (wcscmp(argv[i], L"--auto") == 0) g_autoMode = TRUE;
      else if (wcscmp(argv[i], L"--local") == 0 && i + 1 < argc) {
        wcsncpy(g_localSetup, argv[++i], MAX_PATH - 1);
      }
    }
    if (argv) LocalFree(argv);
  }

  INITCOMMONCONTROLSEX icc;
  icc.dwSize = sizeof(icc);
  icc.dwICC = ICC_PROGRESS_CLASS | ICC_STANDARD_CLASSES;
  InitCommonControlsEx(&icc);

  detect_install();

  WNDCLASSEXW wc;
  memset(&wc, 0, sizeof(wc));
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = WndProc;
  wc.hInstance = hInst;
  wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
  wc.hbrBackground = (HBRUSH)(COLOR_BTNFACE + 1);
  wc.lpszClassName = L"StardewChickenUpdater";
  wc.hIcon = LoadIconW(hInst, MAKEINTRESOURCEW(1));
  wc.hIconSm = wc.hIcon;
  RegisterClassExW(&wc);

  RECT rc = { 0, 0, 460, 276 };
  AdjustWindowRectEx(&rc, WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX, FALSE, 0);
  int w = rc.right - rc.left, h = rc.bottom - rc.top;
  int x = (GetSystemMetrics(SM_CXSCREEN) - w) / 2;
  int y = (GetSystemMetrics(SM_CYSCREEN) - h) / 2;

  g_hwnd = CreateWindowExW(0, L"StardewChickenUpdater", L"Stardew Chicken 更新工具",
                           WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
                           x, y, w, h, NULL, NULL, hInst, NULL);
  if (!g_hwnd) return 1;

  ShowWindow(g_hwnd, SW_SHOW);
  UpdateWindow(g_hwnd);

  MSG msg;
  while (GetMessageW(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  return 0;
}
