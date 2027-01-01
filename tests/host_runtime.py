"""Exercise Linux CLI decisions in temporary profiles, with no real desktop or loginctl."""
import importlib.machinery
import importlib.util
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

sys.dont_write_bytecode = True
base = Path(__file__).resolve().parents[1] / 'assets/linux'
loader = importlib.machinery.SourceFileLoader('cli',str(base / 'linkora-host'))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name,loader))
loader.exec_module(cli)
rt = cli.rt


class TestCLI(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        env = patch.dict(os.environ, {'HOME': tmp.name, 'XDG_CONFIG_HOME': tmp.name}, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def test_distinct_directories_modes_and_missing_service(self):
        self.assertNotEqual(rt.profile('virtual'),rt.profile('desktop'))
        for mode in rt.MODES:
            self.assertRaises(rt.Offline,rt.private_dir,mode)
            path = rt.private_dir(mode,True)
            self.assertEqual(stat.S_IMODE(path.stat().st_mode),0o700)
            self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode),0o700)
            self.assertRaises(rt.Offline,rt.request,mode,'status')
            (path/'control.sock').write_text('unrelated')
            self.assertRaises(rt.Problem,rt.request,mode,'status')
            (path/'control.sock').unlink()
            path.chmod(0o755)
            self.assertRaises(rt.Problem,rt.private_dir,mode)

    def test_never_follow_symbolic_link_for_admin_directory(self):
        destination = self.folder / 'data'
        destination.mkdir(mode=0o700)
        rt.profile('virtual').symlink_to(destination,target_is_directory=True)
        self.assertRaises(rt.Problem, rt.private_dir, 'virtual',True)
        self.assertEqual(list(destination.iterdir()),[])

    def test_cli_requires_mode_when_both_desktops_are_live(self):
        with patch.object(rt,'states',return_value={'desktop':{},'virtual':{}}):
            self.assertRaises(rt.Problem,rt.choose,None)
            self.assertEqual(rt.choose('desktop'),'desktop')
        with patch.object(rt,'states',return_value={'virtual':{}}):
            self.assertEqual(rt.choose(None),'virtual')
        with patch.object(rt,'states',return_value={}):
            self.assertRaises(rt.Offline,rt.choose,None)

    def test_screen_dimensions_and_profile_storage(self):
        for value in ['1024x720','1280x800','1440x900','3840x2160']:
            self.assertEqual(rt.screen_size(value),value)
            self.assertEqual(rt.screen_size(),value)
        self.assertEqual(stat.S_IMODE((rt.private_dir('virtual')/'size').stat().st_mode),0o600)
        for invalid in ['800x600','1200x799','2049x900','4000x6000','1280x720x24','1900x900 -ac','2x2']:
            self.assertRaises(rt.Problem,rt.resolution,invalid)

    def test_no_forwarded_x_display_or_silent_wayland_downgrade(self):
        with patch.object(rt,'_manager_env',return_value={}), patch.object(rt,'_graphical_sessions',return_value=[]):
            os.environ.update(DISPLAY='localhost:10.0',SSH_CONNECTION='dummy')
            self.assertRaises(rt.Problem,rt.desktop_env)
            self.assertRaises(rt.Problem,rt.desktop_env,'192.0.2.1:0')
            self.assertRaises(rt.Problem,rt.desktop_env,':0 -anything')
            self.assertRaises(rt.Problem,rt.desktop_env,None,'/bad')
            os.environ.update(DISPLAY=':0',WAYLAND_DISPLAY='wayland-0',XDG_SESSION_TYPE='wayland')
            self.assertRaises(rt.Problem,rt.desktop_env,':0')

    def test_resolve_owners_explicit_x11_display_and_existing_session(self):
        auth= self.folder/'Xauthority'
        auth.touch(mode=0o600)
        session = dict(Type='x11',Display=':2',Active='yes',LockedHint='no')
        with patch.object(rt,'_graphical_sessions',return_value=[session]), \
             patch.object(rt,'_manager_env',return_value={'XAUTHORITY':str(auth)}), \
             patch.object(rt,'probe',return_value='screen') as probe:
            got = rt.desktop_env()
            self.assertEqual(got['DISPLAY'],':2')
            self.assertEqual(got['XAUTHORITY'],str(auth))
            self.assertEqual(got['XDG_SESSION_TYPE'],'x11')
            self.assertEqual(probe.call_args.args[0],['/usr/bin/xdpyinfo','-display',':2'])
            session['LockedHint']='yes'
            self.assertRaises(rt.Problem,rt.desktop_env)
            session['LockedHint']='no'
            session['Active']='no'
            self.assertRaises(rt.Problem,rt.desktop_env)
        with patch.object(rt,'_graphical_sessions',return_value=[]),patch.object(rt,'_manager_env',return_value={}), \
             patch.object(rt,'probe',return_value='authorized'):
            self.assertEqual(rt.desktop_env(':73',str(auth))['DISPLAY'],':73')
            self.assertRaises(rt.Problem,rt.desktop_env,':73',str(self.folder/'absent'))

    def test_local_audio_never_falls_back_to_real_monitor(self):
        os.environ.update(PULSE_SERVER='unix:/example/real-desktop',PULSE_SOURCE='other')
        with patch.object(rt,'missing',return_value=['pulseaudio']):
            launch = Mock()
            rt.virtual_sound(self.folder,launch)
            launch.assert_not_called()
        self.assertEqual(os.environ['LINKORA_VIRTUAL_AUDIO'],'unavailable')
        self.assertEqual(os.environ['PULSE_SERVER'],'unix:'+str(self.folder/'native'))
        self.assertEqual(os.environ['PULSE_SOURCE'],'linkora_virtual.monitor')

    def test_virtual_display_not_accepted_as_existing_session(self):
        with patch.object(rt,'_manager_env',return_value={}),patch.object(rt,'_graphical_sessions',return_value=[]), \
             patch.object(rt, 'request', return_value={'display':':99'}),patch.object(rt,'probe',return_value='ok'):
            for value in (':99',':99.0'):
                self.assertRaisesRegex(rt.Problem, '独立虚拟桌面',rt.desktop_env,value)
            self.assertEqual(rt.desktop_env(':98')['DISPLAY'],':98')

    def test_ignore_closing_sessions_from_old_logins(self):
        def lookup(cmd):
            if cmd[1]=='list-sessions':
                return f'71 {os.getuid()} demo -\n72 {os.getuid()} demo -\n73 {os.getuid()+1} other -'
            self.assertIn(cmd[2],('71','72'))
            return 'Remote=no\nType=x11\nClass=user\nDisplay=:'+cmd[2]+'\nState='+(
                'closing' if cmd[2]=='71' else 'active')
        with patch.object(rt, 'probe', side_effect=lookup):
            self.assertEqual([i['Display'] for i in rt._graphical_sessions()],[':72'])

    def test_desktop_session_preference_is_explicit_and_validated(self):
        self.assertEqual(rt.session_kind(),'openbox')
        with patch.object(rt, 'ubuntu_missing', return_value=['gnome-shell']):
            self.assertRaises(rt.Problem,rt.session_kind,'ubuntu')
            self.assertEqual(rt.session_kind(),'openbox')
        with patch.object(rt,'ubuntu_missing',return_value=[]):
            self.assertEqual(rt.session_kind('ubuntu'),'ubuntu')
            self.assertEqual(rt.session_kind(),'ubuntu')
            self.assertEqual(stat.S_IMODE((rt.private_dir('virtual')/'session').stat().st_mode),0o600)
        self.assertRaises(rt.Problem,rt.session_kind,'../../bad')
        self.assertRaisesRegex(rt.Problem,'只适用',rt.start,'desktop',session='ubuntu')
        parsed=cli.parser().parse_args(['start','virtual','--session','ubuntu','--size','1600x900'])
        self.assertEqual((parsed.mode,parsed.session),('virtual','ubuntu'))

    def test_private_display_guard_rejects_physical_sessions(self):
        import display_access
        with patch.object(display_access.ct, 'CDLL') as library:
            self.assertRaises(RuntimeError,display_access.PrivateDisplay)
            os.environ.update(LINKORA_DESKTOP_KIND='virtual',DISPLAY=':0')
            auth=self.folder/'.Xauthority'
            auth.touch(mode=0o600)
            os.environ['XAUTHORITY']=str(auth)
            self.assertRaises(RuntimeError,display_access.PrivateDisplay)
            library.assert_not_called()

    def test_guard_removes_only_the_wildcard_local_host_entry(self):
        import display_access as da
        features=Mock()
        initial=(da.Address * 3)()
        initial[0].family=5
        initial[1].family=252
        initial[2].family=0
        def hosts(d,count,enabled):
            count._obj.value=3
            enabled._obj.value=1
            return initial
        features.XListHosts.side_effect=hosts
        guard=da.PrivateDisplay.__new__(da.PrivateDisplay)
        guard.x,guard.display=features,123
        guard.check()
        features.XRemoveHost.assert_called_once()
        self.assertEqual(features.XRemoveHost.call_args.args[1]._obj.family,252)
        features.XEnableAccessControl.assert_not_called()
        features.XFree.assert_called_once()

    def test_command_line_scopes_and_terminal_escape_filter(self):
        new = cli.parser().parse_args(['pair','--virtual'])
        self.assertFalse(any(cli.grants(new).values()))
        self.assertFalse(new.remember)
        self.assertEqual(new.mode,'virtual')
        args = cli.parser().parse_args(['approve','A'*20,'--control','--files','--remember'])
        self.assertEqual(cli.grants(args),{'control':True,'files':True,'audio':False,'clipboard':False})
        self.assertRaises(rt.Problem,cli.decision,args,dict(onlyFiles=True,viewOnly=False,expires=1))
        self.assertRaises(rt.Problem,cli.decision,args,dict(onlyFiles=False,viewOnly=True,expires=1))
        self.assertEqual(cli.safe('aa\x1b\n\u202ebb'),'aabb')

    def test_status_reflects_virtual_service_not_physical_autostart(self):
        with patch.object(rt,'unit_state',return_value='enabled'),patch.object(rt,'linger',return_value='yes'):
            state = cli.lifecycle({'mode':'virtual','autoStart':False})
            self.assertTrue(state['autoStart'])
            self.assertEqual(state['linger'],'yes')
            self.assertFalse(cli.lifecycle({'mode':'desktop','autoStart':False})['autoStart'])


if __name__=='__main__':
    unittest.main()
