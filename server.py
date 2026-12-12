# -*- coding: utf-8 -*-
"""
彩虹棱镜 Prism · 量化小论坛阅读器（本地）

浏览器 <-> 本机 server.py <-> `qc mcp`（官方 quantclass MCP，stdio）
- 只用 Python 自带库；只监听 127.0.0.1。
- 所有论坛访问都走官方 MCP 工具，权限就是你本机 qc 登录账号的权限。
- 帖子正文、图片只放在内存里的短时缓存，不写入磁盘。
- 写操作（投籽、收藏、回复、评论、需求）只在你在页面上点击并确认后才发出。

用法：python server.py [--port 8787] [--no-open]
项目主页：https://github.com/zy09609/prism_forum
"""
import argparse
import base64
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

VERSION = '1.0.0'
ROOT = Path(__file__).resolve().parent
WEB = ROOT / 'web'
TOKEN = secrets.token_urlsafe(24)
DOWNLOAD_DIR = Path.home() / 'Downloads' / '彩虹棱镜附件'

READ_TTL = {  # 秒；只在内存
    'bbs_list': 150, 'bbs_search': 150, 'bbs_needs_list': 120, 'bbs_needs_search': 120,
    'bbs_thread': 90, 'bbs_posts': 30, 'bbs_comments': 30, 'bbs_attachments': 300,
    'bbs_favorite_folders': 30, 'bbs_favorites': 30, 'bbs_needs_show': 30,
    'bbs_vote_status': 20, 'bbs_user': 150,
}
WRITE_TOOLS = {
    'bbs_vote', 'bbs_favorite', 'bbs_favorite_by_name', 'bbs_unfavorite', 'bbs_reply', 'bbs_comment',
    'bbs_delete_comment', 'bbs_needs_support', 'bbs_needs_unsupport', 'bbs_needs_create',
    'bbs_needs_edit', 'bbs_needs_delete', 'bbs_download_attachment',
}
ALLOWED = set(READ_TTL) | WRITE_TOOLS | {'auth_status', 'auth_check', 'auth_login_start', 'auth_login_wait'}
# 页面正常工作至少需要的工具；qc 版本太旧时会提示升级
CORE_TOOLS = {'bbs_list', 'bbs_search', 'bbs_thread', 'bbs_posts', 'auth_status', 'auth_login_start', 'auth_login_wait'}
INSTALL = {
    'windows': 'powershell -ExecutionPolicy ByPass -c "irm https://cdnservice.quantclass.cn/quantclass-cli/install.ps1 | iex"',
    'macos': 'curl -LsSf https://cdnservice.quantclass.cn/quantclass-cli/install.sh | sh',
    'guide': 'https://www.quantclass.cn/MCP',
}


def find_qc():
    """找本机的 qc；找不到返回 None（页面会引导安装）。"""
    exe = 'qc.exe' if os.name == 'nt' else 'qc'
    env = os.environ.get('QC_BIN')
    candidates = [env] if env else []
    candidates.append(shutil.which('qc'))
    home = Path.home()
    candidates += [str(home / '.local' / 'bin' / exe), str(home / '.quantclass-cli' / 'bin' / exe)]
    if sys.platform == 'darwin':
        candidates += ['/opt/homebrew/bin/qc', '/usr/local/bin/qc']
    for c in candidates:
        if c and Path(c).is_file():
            return c
    return None


def installed_version(path):
    """qc 是固定路径的启动器，更新后文件时间可能不变。"""
    try:
        result = subprocess.run([path, '--version'], capture_output=True, timeout=4,
                                creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    except (OSError, subprocess.TimeoutExpired):
        return None
    match = re.search(rb'\b(\d+\.\d+\.\d+)\b', result.stdout or result.stderr)
    return match.group(1).decode() if result.returncode == 0 and match else None


class McpClient:
    """极简 MCP stdio 客户端：一条常驻 `qc mcp`，按 id 分发，可并发调用。"""

    def __init__(self, qc_path):
        self.qc_path = qc_path
        self.proc = None
        self.lock = threading.Lock()
        self.pending = {}
        self.next_id = 0
        self.tools = []
        self.server_info = {}
        self.active = 0

    def _spawn(self):
        # 某些环境里带 CIDR 的 NO_PROXY 会让 qc 报 InvalidURL，子进程里去掉
        env = {k: v for k, v in os.environ.items() if k.lower() != 'no_proxy'}
        flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
        self.proc = subprocess.Popen([self.qc_path, 'mcp'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, env=env, creationflags=flags)
        threading.Thread(target=self._reader, args=(self.proc,), daemon=True).start()
        init = self._request('initialize', {
            'protocolVersion': '2024-11-05', 'capabilities': {},
            'clientInfo': {'name': 'prism-reader', 'version': '1.0'}}, timeout=30)
        self.server_info = init.get('serverInfo', {})
        self._send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
        self.tools = self._request('tools/list', {}, timeout=30).get('tools', [])

    def _reader(self, proc):
        for line in proc.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            slot = self.pending.pop(msg.get('id'), None)
            if slot:
                slot['msg'] = msg
                slot['ev'].set()
        for slot in list(self.pending.values()):  # 进程退出：唤醒所有等待者
            slot['msg'] = {'error': {'message': 'qc mcp 进程已退出'}}
            slot['ev'].set()
        self.pending.clear()

    def _send(self, obj):
        data = (json.dumps(obj, ensure_ascii=False) + '\n').encode('utf-8')
        with self.lock:
            self.proc.stdin.write(data)
            self.proc.stdin.flush()

    def _request(self, method, params, timeout=60):
        with self.lock:
            self.next_id += 1
            rid = self.next_id
        slot = {'ev': threading.Event(), 'msg': None}
        self.pending[rid] = slot
        self._send({'jsonrpc': '2.0', 'id': rid, 'method': method, 'params': params})
        if not slot['ev'].wait(timeout):
            self.pending.pop(rid, None)
            raise TimeoutError('qc mcp 响应超时')
        msg = slot['msg']
        if 'error' in msg:
            raise RuntimeError(msg['error'].get('message', 'MCP 错误'))
        return msg.get('result', {})

    def close(self):
        if self.proc and self.proc.poll() is None:
            try:
                self.proc.stdin.close()  # 让启动器下面的 MCP 进程也收到 EOF
            except OSError:
                self.proc.kill()


class Cache:
    def __init__(self, max_items):
        self.max = max_items
        self.data = OrderedDict()
        self.lock = threading.Lock()

    def get(self, key):
        with self.lock:
            hit = self.data.get(key)
            if not hit:
                return None
            if hit[0] < time.time():
                self.data.pop(key, None)
                return None
            self.data.move_to_end(key)
            return hit[1]

    def put(self, key, value, ttl):
        with self.lock:
            self.data[key] = (time.time() + ttl, value)
            self.data.move_to_end(key)
            while len(self.data) > self.max:
                self.data.popitem(last=False)

    def clear(self, prefixes=None):
        with self.lock:
            if prefixes is None:
                self.data.clear()
            else:
                for k in [k for k in self.data if k.split('|', 1)[0] in prefixes]:
                    self.data.pop(k, None)


MCP = None
MCP_ERROR = ''
MCP_LOCK = threading.Lock()


def mcp_call(name, arguments, timeout=60):
    # 切换版本时让已发出的请求自然结束，尤其不能打断或重发写操作。
    with MCP_LOCK:
        client = MCP
        client.active += 1
    try:
        return client._request('tools/call', {'name': name, 'arguments': arguments}, timeout=timeout)
    finally:
        with MCP_LOCK:
            client.active -= 1
            if client is not MCP and not client.active:
                client.close()


def mcp_ready(recheck=False, check_version=False):
    """确保 qc mcp 在跑；失败时记录原因，返回 bool。"""
    global MCP, MCP_ERROR
    with MCP_LOCK:
        old = MCP if MCP and MCP.proc.poll() is None else None
        if old and not (recheck or check_version):
            return True
        path = find_qc()
        if not path:
            if old:
                return True
            MCP, MCP_ERROR = None, 'qc_missing'
            return False
        if old and not recheck:
            version = installed_version(path)
            if not version or version == old.server_info.get('version'):
                return True
        client = McpClient(path)
        try:
            client._spawn()
            if old and not CORE_TOOLS.issubset(t['name'] for t in client.tools):
                raise RuntimeError('新版 qc 缺少必要工具')
        except Exception as exc:  # noqa: BLE001
            client.close()
            if old:
                print('qc 切换失败，继续使用原连接：%s' % exc, flush=True)
                return True
            MCP, MCP_ERROR = None, 'qc_failed: %s' % exc
            return False
        MCP, MCP_ERROR = client, ''
        if old and not old.active:
            old.close()
        JSON_CACHE.clear()
        IMG_CACHE.clear()
        return True


def status(recheck=False):
    """给页面的「能不能用」总览：qc 装没装、MCP 起没起、登没登录。"""
    out = {'ok': True, 'app': VERSION, 'platform': sys.platform, 'install': INSTALL, 'qc': None, 'stage': 'ready'}
    if not mcp_ready(recheck, check_version=True):
        out['stage'] = 'missing' if MCP_ERROR == 'qc_missing' else 'broken'
        out['error'] = MCP_ERROR
        return out
    names = {t['name'] for t in MCP.tools}
    out['qc'] = {'path': MCP.qc_path, 'version': MCP.server_info.get('version'),
                 'missing': sorted(CORE_TOOLS - names),
                 'unsupported': sorted(n for n in ALLOWED if n not in names and translate(n, {})[0] not in names)}
    if out['qc']['missing']:
        out['stage'] = 'outdated'
        return out
    try:
        auth = tool_json(mcp_call('auth_status', {}))
    except Exception as exc:  # noqa: BLE001
        out['stage'], out['error'] = 'broken', str(exc)
        return out
    out['auth'] = auth.get('data') or auth.get('error')
    if not (auth.get('ok') and auth['data'].get('logged_in')):
        out['stage'] = 'login'
    return out
JSON_CACHE = Cache(400)
IMG_CACHE = Cache(48)
# 写操作之后，哪些读缓存要作废
INVALIDATE = {
    'bbs_vote': {'bbs_vote_status', 'bbs_thread', 'bbs_list', 'bbs_search'},
    'bbs_favorite': {'bbs_favorites', 'bbs_favorite_folders', 'bbs_thread'},
    'bbs_favorite_by_name': {'bbs_favorites', 'bbs_favorite_folders', 'bbs_thread'},
    'bbs_unfavorite': {'bbs_favorites', 'bbs_favorite_folders', 'bbs_thread'},
    'bbs_reply': {'bbs_posts', 'bbs_thread'},
    'bbs_comment': {'bbs_comments', 'bbs_posts'},
    'bbs_delete_comment': {'bbs_comments', 'bbs_posts'},
}
NEEDS_READS = {'bbs_needs_list', 'bbs_needs_search', 'bbs_needs_show'}


def tool_json(result):
    """MCP 工具结果 -> qc 的 JSON 对象。"""
    for part in result.get('content', []):
        if part.get('type') == 'text':
            try:
                return json.loads(part['text'])
            except ValueError:
                return {'ok': False, 'error': {'code': 'tool_error', 'message': part['text'][:500]}}
    return {'ok': False, 'error': {'code': 'empty', 'message': '工具没有返回内容'}}


# qc 0.4 起把同类工具合并成「工具 + action」。页面统一用旧名字调用，
# 这里按本机 qc 实际提供的工具翻译：旧版直接调，新版换成合并后的工具。
LEGACY = {
    'bbs_favorite_folders': ('bbs_favorites', {'action': 'folders'}),
    'bbs_unfavorite': ('bbs_favorite', {'action': 'remove'}),
    'bbs_delete_comment': ('bbs_comment', {'action': 'delete'}),
    'bbs_needs_list': ('bbs_needs_read', {'action': 'list'}),
    'bbs_needs_search': ('bbs_needs_read', {'action': 'search'}),
    'bbs_needs_show': ('bbs_needs_read', {'action': 'show'}),
    'bbs_needs_support': ('bbs_needs_write', {'action': 'support'}),
    'bbs_needs_unsupport': ('bbs_needs_write', {'action': 'unsupport'}),
    'bbs_needs_create': ('bbs_needs_write', {'action': 'create'}),
    'bbs_needs_edit': ('bbs_needs_write', {'action': 'edit'}),
    'bbs_needs_delete': ('bbs_needs_write', {'action': 'delete'}),
}


def translate(name, args):
    names = {t['name'] for t in MCP.tools}
    if name in names or name not in LEGACY:
        return name, args
    real, extra = LEGACY[name]
    return real, dict(args, **extra)


def call_tool(name, args, fresh=False):
    if name not in ALLOWED:
        return {'ok': False, 'error': {'code': 'not_allowed', 'message': '不支持的工具：%s' % name}}
    if not mcp_ready():
        return {'ok': False, 'error': {'code': 'qc_missing' if MCP_ERROR == 'qc_missing' else 'qc_failed',
                                       'message': '没有连上本机的 qc：%s' % MCP_ERROR}}
    args = {k: v for k, v in (args or {}).items() if v is not None and v != ''}
    if name == 'bbs_download_attachment':
        DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
        args['output_dir'] = str(DOWNLOAD_DIR)
    if name == 'bbs_vote' and args.get('votes') not in (1, 2, 3):
        return {'ok': False, 'error': {'code': 'bad_votes', 'message': '投籽数量只能是 1、2、3'}}
    key = name + '|' + json.dumps(args, sort_keys=True, ensure_ascii=False)
    ttl = READ_TTL.get(name)
    if ttl and not fresh:
        hit = JSON_CACHE.get(key)
        if hit is not None:
            return hit
    try:
        real, real_args = translate(name, args)
        out = tool_json(mcp_call(real, real_args, timeout=40 if name == 'auth_login_wait' else 60))
    except Exception as exc:  # noqa: BLE001 - 原样告诉页面
        return {'ok': False, 'error': {'code': 'bridge_error', 'message': str(exc)}}
    if ttl and out.get('ok'):
        JSON_CACHE.put(key, out, ttl)
    if name.startswith('auth_login') or (out.get('error') or {}).get('code') == 'login_required':
        JSON_CACHE.clear()
    if name in WRITE_TOOLS:
        JSON_CACHE.clear(INVALIDATE.get(name) or (NEEDS_READS if name.startswith('bbs_needs') else set()))
    return out


def fetch_image(thread_id, image_id):
    key = '%s/%s' % (thread_id, image_id)
    hit = IMG_CACHE.get(key)
    if hit:
        return hit
    if not mcp_ready():
        return ('error', {'code': 'qc_missing', 'message': '没有连上本机的 qc'})
    result = mcp_call('bbs_thread_image', {'reference': thread_id, 'image_id': image_id}, timeout=90)
    for part in result.get('content', []):
        if part.get('type') == 'image':
            out = (part.get('mimeType') or 'image/png', base64.b64decode(part['data']))
            IMG_CACHE.put(key, out, 1800)
            return out
    # 没拿到图：把 qc 给的原因带回去（例如单张超过 4 MiB 的读取上限）
    err = tool_json(result).get('error') or {}
    out = ('error', {'code': err.get('code') or 'image_failed', 'message': err.get('message') or '图片没有取到'})
    if err.get('retryable') is False:
        IMG_CACHE.put(key, out, 1800)
    return out


MIME = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8', '.woff2': 'font/woff2',
        '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon'}


class Handler(BaseHTTPRequestHandler):
    server_version = 'Prism/1.0'
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):  # 安静
        pass

    def _send(self, code, body, ctype='application/json; charset=utf-8', cache='no-store'):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.end_headers()
        self.wfile.write(body)

    def _local_only(self):
        host = (self.headers.get('Host') or '').split(':')[0]
        if host not in ('127.0.0.1', 'localhost'):
            return False
        return self.headers.get('Sec-Fetch-Site', 'same-origin') in ('same-origin', 'none')

    def do_GET(self):
        if not self._local_only():
            return self._send(403, {'ok': False, 'error': {'message': 'forbidden'}})
        path = urlparse(self.path).path
        if path.startswith('/api/image/'):
            parts = path.split('/')
            if len(parts) == 5 and parts[3].isdigit() and parts[4].isdigit():
                try:
                    img = fetch_image(parts[3], parts[4])
                except Exception as exc:  # noqa: BLE001
                    img = ('error', {'code': 'bridge_error', 'message': str(exc)})
                if img[0] != 'error':
                    return self._send(200, img[1], img[0], cache='private, max-age=1800')
                return self._send(502, {'ok': False, 'error': img[1]})
            return self._send(404, {'ok': False, 'error': {'code': 'not_found', 'message': '图片地址不对'}})
        if path in ('/', '/index.html'):
            html = (WEB / 'index.html').read_text(encoding='utf-8').replace('__PRISM_TOKEN__', TOKEN)
            return self._send(200, html.encode('utf-8'), MIME['.html'])
        target = (WEB / path.lstrip('/')).resolve()
        if WEB in target.parents and target.is_file():
            return self._send(200, target.read_bytes(), MIME.get(target.suffix, 'application/octet-stream'),
                              cache='no-cache')
        self._send(404, b'not found', 'text/plain')

    def do_POST(self):
        if not self._local_only() or self.headers.get('X-Prism-Token') != TOKEN:
            return self._send(403, {'ok': False, 'error': {'message': 'forbidden'}})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
        except ValueError:
            return self._send(400, {'ok': False, 'error': {'message': 'bad json'}})
        path = urlparse(self.path).path
        if path == '/api/call':
            return self._send(200, call_tool(body.get('tool'), body.get('args'), bool(body.get('fresh'))))
        if path == '/api/batch':  # 一次并发多条只读调用
            calls = body.get('calls') or []
            if len(calls) > 8 or any(c.get('tool') in WRITE_TOOLS for c in calls):
                return self._send(400, {'ok': False, 'error': {'message': 'bad batch'}})
            out = [None] * len(calls)

            def run(i, c):
                out[i] = call_tool(c.get('tool'), c.get('args'), bool(body.get('fresh')))
            threads = [threading.Thread(target=run, args=(i, c)) for i, c in enumerate(calls)]
            [t.start() for t in threads]
            [t.join() for t in threads]
            return self._send(200, {'ok': True, 'results': out})
        if path == '/api/status':
            return self._send(200, status(bool(body.get('recheck'))))
        if path == '/api/meta':
            if not mcp_ready():
                return self._send(200, {'ok': False, 'error': {'code': 'qc_missing'}})
            desc = {t['name']: t.get('description', '') for t in MCP.tools}
            return self._send(200, {'ok': True, 'server': MCP.server_info, 'tools': sorted(desc),
                                    'descriptions': desc, 'download_dir': str(DOWNLOAD_DIR)})
        self._send(404, {'ok': False, 'error': {'message': 'not found'}})


class PrismServer(ThreadingHTTPServer):
    # Windows 的 SO_REUSEADDR 允许两个进程同时监听同一地址。
    if os.name == 'nt':
        allow_reuse_address = False
        allow_reuse_port = False

        def server_bind(self):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            super().server_bind()


def main():
    ap = argparse.ArgumentParser(description='彩虹棱镜 Prism · 量化小论坛阅读器')
    ap.add_argument('--port', type=int, default=8787)
    ap.add_argument('--no-open', action='store_true', help='不自动打开浏览器')
    opts = ap.parse_args()
    url = 'http://127.0.0.1:%d/' % opts.port
    try:
        httpd = PrismServer(('127.0.0.1', opts.port), Handler)
    except OSError:
        print('端口 %d 已被占用，彩虹棱镜可能已经在运行，直接打开：%s' % (opts.port, url))
        if not opts.no_open:
            webbrowser.open(url)
        return 0
    httpd.daemon_threads = True
    if mcp_ready():
        print('彩虹棱镜 %s 已启动：%s   （qc %s，%d 个 MCP 工具；按 Ctrl+C 退出）' % (
            VERSION, url, MCP.server_info.get('version', '?'), len(MCP.tools)), flush=True)
    else:
        print('彩虹棱镜 %s 已启动：%s   （还没连上 qc：%s，请打开页面按提示操作；按 Ctrl+C 退出）' % (
            VERSION, url, MCP_ERROR), flush=True)
    if not opts.no_open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if MCP:
            MCP.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
