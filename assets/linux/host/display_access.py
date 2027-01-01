"""Maintain cookie-based access on the private Xvfb started for this session only."""
import ctypes as ct
import os
from pathlib import Path
import re

# Xauth.h / Xlib.h
FAMILY_LOCAL_HOST = 252


class Address(ct.Structure):
    _fields_ = [('family', ct.c_int), ('length', ct.c_int), ('address', ct.c_void_p)]


class PrivateDisplay:
    """Shell startup files sometimes run xhost +local:. Keep the new display private.

    Do not inspect the system X server or read cookie data. Only the virtual-session
    launcher constructs this object, after entering its own xvfb-run context.
    """
    def __init__(self):
        authority = Path(os.environ.get('XAUTHORITY', ''))
        if (os.environ.get('LINKORA_DESKTOP_KIND') != 'virtual' or
                not re.fullmatch(r':[0-9]{1,5}', os.environ.get('DISPLAY', '')) or
                not authority.parent.name.startswith('xvfb-run.') or
                authority.name != 'Xauthority' or not authority.is_file() or
                authority.stat().st_uid != os.getuid() or authority.stat().st_mode & 0o077):
            raise RuntimeError('无法确认独立 Xvfb 显示环境，未修改访问控制')
        x = self.x = ct.CDLL('libX11.so.6')
        p = ct.c_void_p
        ip = ct.POINTER(ct.c_int)
        x.XOpenDisplay.argtypes, x.XOpenDisplay.restype = [ct.c_char_p], p
        x.XListHosts.argtypes, x.XListHosts.restype = [p, ip, ip], ct.POINTER(Address)
        x.XEnableAccessControl.argtypes = [p]
        x.XRemoveHost.argtypes = [p, ct.POINTER(Address)]
        x.XFlush.argtypes = [p]
        x.XFree.argtypes = [p]
        x.XCloseDisplay.argtypes = [p]
        self.display = x.XOpenDisplay(None)
        if not self.display:
            raise RuntimeError('无法验证独立 X11 显示的访问范围')
        self.check()

    def check(self):
        x, d = self.x, self.display
        number, enabled = ct.c_int(), ct.c_int()
        hosts = x.XListHosts(d, ct.byref(number), ct.byref(enabled))
        try:
            if not enabled.value:
                x.XEnableAccessControl(d)
            # Do not remove explicit localuser or other host records.
            for i in range(number.value):
                if hosts[i].family == FAMILY_LOCAL_HOST:
                    x.XRemoveHost(d, ct.byref(hosts[i]))
            x.XFlush(d)
        finally:
            if hosts:
                x.XFree(hosts)

    def close(self):
        if self.display:
            self.x.XCloseDisplay(self.display)
            self.display = None
