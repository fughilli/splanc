# exp only: a scripted console on a meshdev C6's USB serial (no TCP bridge, so the run is not
# paced to the wall clock). Provisions Wi-Fi, then turns the mesh on, like the HITL tests do by
# hand; logs milestones with the virtual time on stderr ("@<s> <what>"), every 5 s a tick.
CONFIG = {}  # speed.py writes a copy of this file per machine with its settings here


class Peer:
    def __init__(self, ctx):
        self.ctx = ctx
        c = CONFIG
        self.prov = c.get("prov", 1)
        self.mesh = c.get("mesh", 1)
        self.key = c.get("key", "1a2b3c4d " + "6b" * 32)
        self.name = c.get("name", "?")
        self.buf = bytearray()
        self.step = 0
        self.q = []
        self.done = False
        ctx.schedule_periodic(5_000_000)

    def info(self, m):
        self.ctx.info(f"@{self.ctx.now_us / 1e6:.3f} {self.name} {m}")

    def send(self, t):
        self.ctx.send((t + "\n").encode())
        self.info(f"> {t.split()[0]} {t.split()[1] if len(t.split()) > 1 else ''}")

    def on_timer(self):
        self.info("tick")
        if self.q:
            self.send(self.q.pop(0))

    def on_byte(self, b):
        if self.done:
            return
        if isinstance(b, (bytes, bytearray)):
            for x in b:
                self.on_byte(x)
            return
        if b != 10:
            if len(self.buf) < 400:
                self.buf.append(b)
            return
        line = self.buf.decode(errors="replace")
        self.buf.clear()
        if self.step == 0 and ("[stack]" in line or "[player-netstack]" in line):
            self.step = 1
            self.info("booted")
            if self.prov:
                self.send("PROV simnet simpassword")
            else:
                self.done = True
        elif self.step == 1 and ("DHCP LEASE" in line or "TCP LISTEN" in line):
            self.step = 2
            self.info("lease")
            if self.mesh:
                self.q = ["MESH DISCOVER off", "MESH ON", "MESH KEY " + self.key]
            else:
                self.done = True
        elif self.step == 2 and "[mesh] ok key" in line:
            self.info("mesh keyed")
            self.done = True
