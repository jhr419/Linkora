#!/usr/bin/python3 -I
import os,glob,math,struct,subprocess
sockets = [p for p in glob.glob(f'/run/user/{os.getuid()}/linkora-*/sound/native') if os.stat(p).st_uid==os.getuid()]
assert len(sockets)==1
server='unix:'+sockets[0]
sinks=subprocess.check_output(['pactl','--server='+server,'list','short','sinks']).decode().strip().splitlines()
assert len(sinks)==1 and 'linkora_virtual' in sinks[0] and 'module-null-sink' in sinks[0]
data=b''.join(struct.pack('<hh',int(2600*math.sin(2*math.pi*i/120)),int(2600*math.sin(2*math.pi*i/120))) for i in range(48000))
subprocess.run(['pacat','-s',server,'-d','linkora_virtual','--playback','--rate=48000','--format=s16le','--channels=2'],input=data*10,check=True,timeout=35)
print('virtual-only')
