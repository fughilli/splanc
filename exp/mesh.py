# exp only: several ESP32-C6s on one simulated Wi-Fi medium, with our own netstack's peer frames.
import os,re,socket,subprocess,sys,threading,time,tarfile,json,shlex
sim=os.environ['PYRITE_SIM']; esp=shlex.split(os.environ['HITL_PYRITE_ESPTOOL']); out=os.environ['OUT']; os.makedirs(out,exist_ok=True)
MAC=lambda i:f"24:0a:c4:00:00:{0x10+0x10*i:02x}"
def merge(bundle):
    d=bundle+'.d'; os.makedirs(d,exist_ok=True); tarfile.open(bundle).extractall(d); s=json.load(open(d+'/flash.json')); o=bundle+'.bin'
    c=esp+['--chip','esp32c6','merge-bin','--pad-to-size','4MB','-o',o]
    for im in s['images']: c+=[im['offset'],os.path.join(d,im['file'])]
    subprocess.run(c,check=True,capture_output=True); return o
class Bench:
    def __init__(s,name,bundle,n,port,ap=True):
        img=os.path.abspath(merge(bundle)); s.n=n; s.lines=[[] for _ in range(n)]; s.raw=[]; names=[f'n{i}' for i in range(n)]
        y='machines:\n'
        for i,m in enumerate(names):
            f=f'{img}.{name}.{i}'; subprocess.run(['cp',img,f],check=True); open(f'{f}.board','w').write('flashdev:\n    jedecId: 0x464016\n')
            y+=f'  {m}:\n    mcu: ESP32-C6\n    mac: "{MAC(i)}"\n    flash: {f}\n    overlay: {f}.board\n'
        y+='media:\n  - type: wifi\n    channel: 1\n    connect: ['+', '.join(f'{m}.wifi' for m in names)+']\n'
        if ap: y+='    ap: { ssid: simnet, password: simpassword }\n    gateway: {}\n'
        for i,m in enumerate(names): y+=f'  - type: uart\n    connect: [{m}.usj]\n    bridge: tcp:{port+i}\n'
        y+='timeout: 4000\n'; open(f'{out}/{name}.yaml','w').write(y); print(f'##### {name}\n{y}',flush=True)
        s.t0=time.time(); s.p=subprocess.Popen([sim,'run','--scenario',f'{out}/{name}.yaml','--real-time'],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,errors='replace')
        s.f=open(f'{out}/{name}.sim.log','w')
        def pump():
            for l in s.p.stdout: s.f.write(l); s.f.flush(); s.raw.append(l)
        threading.Thread(target=pump,daemon=True).start(); s.s=[None]*n
        for i in range(n):
            for _ in range(60):
                if s.p.poll() is not None: return
                try: s.s[i]=socket.create_connection(('127.0.0.1',port+i),timeout=3); break
                except OSError: time.sleep(1)
            if s.s[i]: threading.Thread(target=s.read,args=(i,name),daemon=True).start()
    def read(s,i,name):
        f=open(f'{out}/{name}.n{i}.log','w'); b=b''; s.s[i].settimeout(None)
        while True:
            try: c=s.s[i].recv(65536)
            except OSError: break
            if not c: break
            b+=c; *L,b=b.split(b'\n')
            for l in L: l=l.decode(errors='replace').rstrip('\r'); s.lines[i].append(l); f.write(f'{time.time()-s.t0:.2f} {l}\n'); f.flush()
    def send(s,i,t): s.s[i].sendall((t+'\n').encode())
    def wait(s,i,rx,to,frm=0):
        e=time.time()+to
        while time.time()<e:
            for l in s.lines[i][frm:]:
                if re.search(rx,l): return l
            if s.p.poll() is not None: break
            time.sleep(.2)
        return None
    def cmd(s,i,t,rx,to=40): m=len(s.lines[i]); s.send(i,t); r=s.wait(i,rx,to,m); print(f'n{i} < {t if "KEY" not in t else t.split()[0]+" KEY"} | {r}',flush=True); return r
    def ok(s): return s.p.poll() is None and all(s.s)
    def close(s):
        print('sim rc',s.p.poll(),''.join(s.raw[-12:])[-1800:],flush=True); s.p.terminate()
        try: s.p.wait(20)
        except Exception: s.p.kill()
def spike(ap):
    b=Bench('spike_ap' if ap else 'spike_noap','spike.tar',2,24100 if ap else 24200,ap)
    if b.ok():
        for i in (0,1):
            print('boot',i,b.wait(i,r'\[stack\]|\[player-netstack\]',150)); b.cmd(i,'MESH DISCOVER off',r'\[mesh\] (discovery|ok)'); b.cmd(i,'MESH ON',r'\[mesh\] ok'); b.cmd(i,'MESH KEY '+'5a'*16,r'\[mesh\] ok'); b.cmd(i,f'MESH ID {i+1}',r'\[mesh\] ok'); b.cmd(i,'MESH IDLE',r'\[mesh\] ok'); b.cmd(i,'MESH CH 1',r'\[mesh\] ok'); b.cmd(i,'MESH BLEADV 0',r'\[mesh\] ok')
        mac=[(re.search(r'mac=(\S+)',b.cmd(i,'MESH INFO',r'\[mesh\] info') or '') or [0,None])[1] for i in (0,1)]; b.cmd(1,'MESH RXV 3',r'\[mesh\] ok'); tag=0
        for nm,tx,kw in (('broadcast a>b',0,''),('broadcast b>a',1,''),('unicast+ack a>b',0,f'da={mac[1]} ack=1 tries=4'),('unicast+ack b>a',1,f'da={mac[0]} ack=1 tries=4'),('unicast nobody',0,'da=0a:5c:4d:f3:00:99 ack=1 tries=4'),('ping a>b',0,f'da={mac[1]} ack=1 tries=4 type=ping')):
            tag+=1; print('---',nm); b.cmd(1-tx,'MESH RESET',r'\[mesh\] ok'); m=len(b.lines[tx]); b.cmd(tx,f'MESH TX n=50 iv=20000 tag={tag} len=100 {kw}'.strip(),r'txend',90)
            time.sleep(3)
            for i in (tx,1-tx):
                k=len(b.lines[i]); b.send(i,'MESH STATS'); b.wait(i,'statsend',20,k)
                for l in b.lines[i][k:]:
                    if '[mesh]' in l: print(f'   n{i} {l[:400]}')
            P=[l for l in b.lines[tx][m:] if '[mesh] pong' in l]
            if P: print('   pongs',len(P),P[0])
        for l in b.lines[1]:
            if '[mesh] rxv' in l: print(l[:330])
    for i in (0,1): print(f'last n{i}',b.lines[i][-3:])
    b.close()
def syntax():
    # which station does a forward reach, and what does a per-link loss rule look like? (error texts list the keys)
    for nm,x in (('forward',"    gateway: { forward: [{ host: 24990, device: 443, bogus: 1 }] }\n"),('impairment',"    gateway: {}\n    impairment: { bogus: 1 }\n"),('rule',"    gateway: {}\n    impairment: { rules: [{ sender: n0, receiver: n1, bogus: 1 }] }\n")):
        y='machines:\n  n0: { mcu: ESP32-C6, mac: "24:0a:c4:00:00:10" }\n  n1: { mcu: ESP32-C6, mac: "24:0a:c4:00:00:20" }\nmedia:\n  - type: wifi\n    channel: 1\n    connect: [n0.wifi, n1.wifi]\n    ap: { ssid: a, password: simpassword }\n'+x
        open(f'{out}/s.yaml','w').write(y); p=subprocess.run([sim,'check','--scenario',f'{out}/s.yaml'],capture_output=True,text=True,timeout=60); print('##',nm,p.returncode,(p.stdout+p.stderr)[-900:],flush=True)
def mesh(n):
    b=Bench(f'mesh{n}','mesh.tar',n,24300+10*n)
    st=lambda: [int((re.findall(r'\[net\] t=(\d+)',' '.join(x)) or [0])[-1])/1000 for x in b.lines]
    if b.ok():
        N=range(n)
        for i in N: print('boot',i,bool(b.wait(i,r'\[stack\]|\[player-netstack\]',240)))
        for i in N: b.send(i,'PROV simnet simpassword')
        for i in N: print('lease',i,b.wait(i,r'DHCP LEASE|TCP LISTEN',400))
        print('sim s',st(),'wall',round(time.time()-b.t0)); mid,site='1a2b3c4d','6b'*32
        def all_(t,rx,to):
            m=[len(x) for x in b.lines]
            for i in N: b.send(i,t)
            for i in N: print(f'n{i}',t.split()[0:2],(b.wait(i,rx,to,m[i]) or 'None')[:150],flush=True)
        all_('MESH DISCOVER off',r'discovery off',60); all_('MESH ON',r'\[mesh\] ok on',90); k=[len(x) for x in b.lines]; all_(f'MESH KEY {mid} {site}',r'\[mesh\] ok key',90)
        for r in range(9):
            time.sleep(45); m=[len(x) for x in b.lines]
            for i in N: b.send(i,'MESH NB')
            for i in N: b.wait(i,'nbend',60,m[i])
            nb=[sum('nb id=' in l and 'advert=1' in l for l in b.lines[i][m[i]:]) for i in N]; print('round',r,'members seen',nb,'sim s',st(),'wall',round(time.time()-b.t0),flush=True)
            if min(nb)==n-1 and r>3: break
        m=[len(x) for x in b.lines]
        for c,e in (('MESH INFO','infoend'),('MESH NB','nbend'),('MESH STATS','statsend'),('MESH TIME','timeend')):
            q=[len(x) for x in b.lines]
            for i in N: b.send(i,c)
            for i in N: b.wait(i,e,60,q[i])
        for i in N:
            print(f'== n{i}')
            for l in b.lines[i][k[i]:m[i]]:
                if re.search(r'\[mesh\] (joined|member)|\[mt\] state|rst:|panic',l): print('  ',l[:200])
            for l in b.lines[i][m[i]:]:
                if re.search(r'\[mesh\] (info|nb|link|env|meshst)|\[mt\] time|rst:',l): print('  ',l[:520])
    b.close()
if __name__=='__main__':
    for f in (syntax,lambda:mesh(3)):
        try: f()
        except Exception as e: import traceback; traceback.print_exc()
