#!/usr/bin/env python3
"""TEST ONLY: loads the two mesh effects onto three splanc.minis through board 3.

    python3 load_mini.py STEP --gateway ADDRESS-OF-3 --agent splanc-agent.mjs --effects FOLDER [--go]

STEP, in this order:
  check    who is in the mesh and which topics are heard (reads only)
  rock     board 3 alone, over a direct connection (needs no rights in the mesh): touch driver,
           and the name "rock/" before its topics. On an image that doesn't store that name,
           again after every restart of board 3
  scenes   stores the scenes "rock" and "handoff" on all three
  tilt     plays "rock": A and B follow board 3's motion
  handoff  plays "handoff": a tap on board 3 sends the light from A to B and back
  tap N    test without a touch module: sets the tap count to N on A and B

scenes, tilt, handoff and tap go through the mesh: one made in the app refuses them until the
app gives this agent permission. A lamp takes one connection: close the app's before "rock".

    bazel run //tools/minilab:load_mini -- STEP ...    (full paths)

Without --go it only prints the calls and checks them against the agent's own list of tools; it
connects to no lamp. No firmware, Wi-Fi, map or mesh key is touched.
"""
import argparse, asyncio, json, os, subprocess, sys, tempfile, time

N3, NA, NB = 0xF060, 0xA388, 0x927C
IDLE = "uniform vec3 tint : color = 0.10, 0.05, 0.02;\nvec3 shade(Led led) { return tint; }\n"


class Agent:
    def __init__(self, a):
        env, args = dict(os.environ), ["node", a.agent, "--no-mdns"]
        if a.go:
            args += ["--host", a.gateway]
            if a.step == "rock":  # its own settings: it knows this one lamp only
                env["SPLANC_CONFIG_DIR"] = tempfile.mkdtemp(prefix="load-mini-")
        else:  # its own empty settings: it knows no lamp
            env["SPLANC_CONFIG_DIR"] = tempfile.mkdtemp(prefix="load-mini-")
            args += ["--host", "127.0.0.1:9"]  # nothing is there; without a host it searches the network
        self.p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, text=True)
        self.n = 0
        self.rpc("initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                                "clientInfo": {"name": "load-mini", "version": "1"}})
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def send(self, m):
        self.p.stdin.write(json.dumps(m) + "\n")
        self.p.stdin.flush()

    def rpc(self, method, params):
        self.n += 1
        self.send({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params})
        for line in self.p.stdout:
            m = json.loads(line)
            if m.get("id") == self.n:
                if "error" in m:
                    sys.exit("agent: %s" % m["error"])
                return m["result"]
        sys.exit("the agent ended")

    def close(self):
        self.p.stdin.close()
        self.p.terminate()
        self.p.wait(10)


def calls(a) -> list:
    fx = lambda n: open(os.path.join(a.effects, n), encoding="utf-8").read()  # noqa: E731
    g = {"gateway": a.gateway}
    idle = {"nodes": [N3], "source": IDLE, "name": "mini-idle"}
    if a.step == "check":
        return [("get_mesh", dict(g)), ("list_topics", dict(g)), ("list_scenes", dict(g))]
    if a.step == "rock":
        return [
            ("deploy_driver", {"source": fx("touch_driver.fx"), "interval_ms": 20, "name": "mini-touch", "players": [a.gateway]}),
        ]
    if a.step == "scenes":
        return [
            ("save_scene", {"name": "rock", "id": "rock", "entries": [
                {"nodes": [NA, NB], "source": fx("rock_follow.fx"), "name": "mini-rock"}, idle], **g}),
            ("save_scene", {"name": "handoff", "id": "handoff", "entries": [
                {"nodes": [NA], "source": fx("handoff_A.fx"), "name": "mini-handoff-a"},
                {"nodes": [NB], "source": fx("handoff_B.fx"), "name": "mini-handoff-b"}, idle], **g}),
        ]
    if a.step == "tap":
        if a.count is None:
            sys.exit("tap needs a number: tap 1, then tap 2, ...")
        return [("publish_topic", {"name": "rock/pad/taps", "values": [a.count], "nodes": [NA, NB], **g})]
    return [("cue_scene", {"id": {"tilt": "rock", "handoff": "handoff"}[a.step], **g})]


async def direct(host: str, port: int, change: bool) -> str:
    """Board 3 itself: '' or why not. With `change` the name "rock/" goes before its topics."""
    import update
    from update import oc, pb

    lamp = update.Lamp(host, port)
    try:
        await lamp.open(time.monotonic() + 20)
        m = await oc.rpc(lamp, oc.client(get_mesh=pb.GetMesh()), "mesh", timeout=8)
        if m.state.node != N3:
            return "this lamp is %04x, not board 3 (%04x)" % (m.state.node, N3)
        if change:
            # Exactly this name: with one of 4 letters the tap count no longer fits the packet.
            p = pb.TopicPublish(set=True, hz=20, mesh_scope=False, prefix="rock/")
            await lamp.send(oc.client(set_topic=pb.SetTopic(publish=p)))
            await oc.rpc(lamp, oc.client(get_mesh=pb.GetMesh()), "mesh", timeout=8)  # it still answers
        return ""
    finally:
        await lamp.close()


def wrong(tool, args) -> str:
    """'' or why the agent's own description of the tool refuses these arguments."""
    s = tool["inputSchema"]
    for k in args:
        if k not in s.get("properties", {}):
            return "unknown argument " + k
    for k in s.get("required", []):
        if k not in args:
            return "missing argument " + k
    return ""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("step", choices=("check", "rock", "scenes", "tilt", "handoff", "tap"))
    ap.add_argument("count", type=int, nargs="?")
    ap.add_argument("--gateway", required=True)
    ap.add_argument("--agent", required=True)
    ap.add_argument("--effects", default="fx_compiler/tests/mini_effects")
    ap.add_argument("--go", action="store_true", help="really do it")
    a = ap.parse_args()
    todo = calls(a)
    if a.go and a.step == "rock":
        why = asyncio.run(direct(a.gateway, 443, False))
        if why:
            print("STOP, nothing changed: " + why)
            return 1
    agent = Agent(a)
    try:
        tools = {t["name"]: t for t in agent.rpc("tools/list", {})["tools"]}
        for name, args in todo:
            why = wrong(tools[name], args) if name in tools else "the agent has no such tool"
            if why:
                print("STOP: %s: %s" % (name, why))
                return 1
        if a.go and a.step not in ("check", "rock"):  # all three there, before anything is changed
            r = agent.rpc("tools/call", {"name": "get_mesh", "arguments": {"gateway": a.gateway}})
            text = "\n".join(c.get("text", "") for c in r["content"])
            gone = [n for n, i in (("3", N3), ("A", NA), ("B", NB)) if str(i) not in text]
            if r.get("isError") or gone:
                print("STOP, nothing changed. Not in the mesh: %s\n%s" % (", ".join(gone) or "?", text[:1500]))
                return 1
        for name, args in todo:
            short = {k: (v if k != "source" else "(%d letters)" % len(v)) for k, v in args.items() if k != "entries"}
            if "entries" in args:
                short["entries"] = [{k: (v if k != "source" else "(%d letters)" % len(v)) for k, v in e.items()} for e in args["entries"]]
            print(("DO   " if a.go else "WOULD ") + name, json.dumps(short), flush=True)
            if a.go:
                r = agent.rpc("tools/call", {"name": name, "arguments": args})
                print("\n".join(c.get("text", "") for c in r["content"]), flush=True)
                if r.get("isError"):
                    print("STOP: %s failed, nothing after it was done" % name)
                    return 1
    finally:
        agent.close()
    if a.step == "rock":
        print(("DO   " if a.go else "WOULD ") + 'set_topic, direct: 20 Hz, one hop, name "rock/"')
        if a.go:
            why = asyncio.run(direct(a.gateway, 443, True))
            print("STOP: " + why if why else 'sent; the lamp gives no answer to it: "check" shows whether rock/... is heard')
            return int(bool(why))
    return 0


if __name__ == "__main__":
    sys.exit(main())
