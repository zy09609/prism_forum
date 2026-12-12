import threading
import unittest
from unittest.mock import Mock, patch

import server


class PrismTests(unittest.TestCase):
    def test_duplicate_listener(self):
        with server.PrismServer(('127.0.0.1', 0), server.Handler) as first:
            with self.assertRaises(OSError):
                with server.PrismServer(first.server_address, server.Handler):
                    self.fail('端口已被占用')

    def setUp(self):
        self.old = server.McpClient('qc')
        self.old.proc = Mock()
        self.old.proc.poll.return_value = None
        self.old.server_info = {'version': '0.4.0'}
        self.old.close = Mock()
        for p in (patch.object(server, 'MCP', self.old),
                  patch.object(server, 'find_qc', return_value='qc'),
                  patch.object(server, 'JSON_CACHE', server.Cache(1)),
                  patch.object(server, 'IMG_CACHE', server.Cache(1))):
            p.start()
            self.addCleanup(p.stop)

    def test_no_restart_on_matching_or_unknown_version(self):
        with patch.object(server, 'installed_version', side_effect=['0.4.0', None]) as probe:
            self.assertTrue(server.mcp_ready())
            probe.assert_not_called()
            for _ in range(2):
                self.assertTrue(server.mcp_ready(check_version=True))
                self.assertIs(server.MCP, self.old)

    @patch.object(server, 'installed_version', return_value='0.5.0')
    def test_failed_upgrade_keeps_connection(self, probe):
        with patch.object(server.McpClient, '_spawn', side_effect=OSError('test')):
            self.assertTrue(server.mcp_ready(check_version=True))
        self.assertIs(server.MCP, self.old)
        self.old.close.assert_not_called()

    @patch.object(server, 'installed_version', return_value='0.5.0')
    def test_reopen_during_request(self, probe):
        started, release = threading.Event(), threading.Event()

        def spawn(client):
            client.server_info = {'version': '0.5.0'}
            client.tools = [{'name': name} for name in server.CORE_TOOLS]
            client.proc = Mock()
            client.proc.poll.return_value = None
            client._request = Mock(return_value={'content': [
                {'type': 'text', 'text': '{"ok":true,"data":{"logged_in":true}}'}]})

        self.old._request = Mock(side_effect=lambda *a, **kw: (started.set(), release.wait(5)))
        request = threading.Thread(target=server.mcp_call, args=('bbs_list', {}))
        request.start()
        try:
            self.assertTrue(started.wait(2))
            with patch.object(server.McpClient, '_spawn', spawn):
                self.assertEqual(server.status()['qc']['version'], '0.5.0')
            self.old.close.assert_not_called()
        finally:
            release.set()
            request.join(5)
        self.old.close.assert_called_once()
        self.old._request.assert_called_once()
