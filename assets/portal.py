"""Forward approved mouse and keyboard events through the Wayland desktop portal."""
import ctypes
import json
import os
import secrets
import sys

from gi.repository import Gio, GLib

BUS = 'org.freedesktop.portal.Desktop'
ROOT = '/org/freedesktop/portal/desktop'
REMOTE = 'org.freedesktop.portal.RemoteDesktop'
SCREEN = 'org.freedesktop.portal.ScreenCast'
connection = Gio.bus_get_sync(Gio.BusType.SESSION)
loop = GLib.MainLoop()
v = GLib.Variant
path = None
stream = None
size = (1, 1)
xkb = ctypes.CDLL('libxkbcommon.so.0')
xkb.xkb_keysym_from_name.argtypes = [ctypes.c_char_p, ctypes.c_int]
xkb.xkb_keysym_from_name.restype = ctypes.c_uint32


def request(interface, method, signature, args, options, then):
    token = 'lk' + secrets.token_hex(12)
    sender = connection.get_unique_name().lstrip(':').replace('.', '_')
    expected = ROOT + '/request/' + sender + '/' + token
    options['handle_token'] = v('s', token)

    def response(*event):
        connection.signal_unsubscribe(subscription)
        code, details = event[5].unpack()
        if code:
            loop.quit()
            return
        then(details)

    subscription = connection.signal_subscribe(
        BUS, 'org.freedesktop.portal.Request', 'Response', expected, None,
        Gio.DBusSignalFlags.NONE, response)
    connection.call_sync(BUS, ROOT, interface, method,
                         v(signature, (*args, options)), None,
                         Gio.DBusCallFlags.NONE, 8000, None)


def created(result):
    global path
    path = result['session_handle']
    connection.signal_subscribe(BUS, 'org.freedesktop.portal.Session', 'Closed',
                                path, None, Gio.DBusSignalFlags.NONE, lambda *_: loop.quit())
    request(REMOTE, 'SelectDevices', '(oa{sv})', (path,), {'types': v('u', 3)}, sources)


def sources(_):
    request(SCREEN, 'SelectSources', '(oa{sv})', (path,),
            {'types': v('u', 1), 'multiple': v('b', False)}, start)


def start(_):
    request(REMOTE, 'Start', '(osa{sv})', (path, ''), {}, ready)


def ready(result):
    global stream, size
    if not result.get('streams') or not result.get('devices', 0):
        loop.quit()
        return
    stream, props = result['streams'][0]
    size = props.get('logical_size') or props.get('size')
    if not size:
        loop.quit()
        return
    print('READY', flush=True)


def send(method, args, *values):
    connection.call(BUS, ROOT, REMOTE, 'Notify' + method,
                    v('(oa{sv}' + args + ')', (path, {}, *values)), None,
                    Gio.DBusCallFlags.NONE, 3000, None, None, None)


pending = b''


def read_input(_, status):
    global pending
    data = os.read(0, 16384)
    if not data:
        loop.quit()
        return False
    pending += data
    while b'\n' in pending:
        line, pending = pending.split(b'\n', 1)
        if not line or stream is None:
            continue
        action, x, y = json.loads(line)
        if action == 'm':
            send('PointerMotionAbsolute', 'udd', stream, x * (size[0]-1), y * (size[1]-1))
        elif action == 'b':
            send('PointerButton', 'iu', [272, 274, 273][x], y)
        elif action == 'w':
            send('PointerAxis', 'dd', float(x), float(y))
        elif action == 'r':
            send('PointerMotion', 'dd', float(x), float(y))
        elif action == 'k':
            key = xkb.xkb_keysym_from_name(x.encode('ascii'), 0)
            if key:
                send('KeyboardKeysym', 'iu', key, y)
    return True


GLib.io_add_watch(0, GLib.IO_IN | GLib.IO_HUP, read_input)
request(REMOTE, 'CreateSession', '(a{sv})', (),
        {'session_handle_token': v('s', 'ls' + secrets.token_hex(12))}, created)
loop.run()

