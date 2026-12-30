"""Place and route splanc-touch by hand (single front layer; the back is only
the electrode). Run: "$(ato --python-path)" scripts/route.py
ATtiny1616 QFN at (0, 1) rotated 180. The mirrored Qwiic pin order is resolved
by wrapping the bus behind CN1, so no net crosses another. Programming pads:
row at y = 9.8, 2.54 mm pitch: UPDI, 3V3, GND (x = 0.6, 3.14, 5.68)."""
import json
from fileformats.bindings.python import PCBBossClient
def t(net,w,*pts): return {"op":"add","kind":"trace","net":net,"layer":"front_conductor","width_mm":w,"points":[{"x":x,"y":y} for x,y in pts]}
P=lambda c,x,y,r: {"component":c,"x_mm":x,"y_mm":y,"rotation_deg":r}
poses=[P("qwiic[0]",-9.35,0,90),P("qwiic[1]",9.35,0,270),P("mcu",0,1,180),P("vdd_dec",-0.2,4.4,0),
 P("sda_pu",-4.8,-0.5,180),P("scl_pu",-2.7,-1.37,90),P("pu_jumper",-4.0,1.3,90),
 # address row, A3 left .. A0 right, 1.55 mm pitch
 P("addr_jumper[3]",0.6,6.3,270),P("addr_jumper[2]",2.15,6.3,270),P("addr_jumper[1]",3.7,6.3,270),P("addr_jumper[0]",5.25,6.3,270),
 P("prog[0]",0.6,9.8,0),P("prog[1]",3.14,9.8,0),P("prog[2]",5.68,9.8,0)]
e=[{"op":"delete","nets":["*"],"kinds":["trace","via","zone"]},
 # the electrode: the whole back face
 {"op":"add","kind":"zone","net":"ELECTRODE","layer":"back_conductor","points":[{"x":x,"y":y} for x,y in ((-12.5,-12.5),(12.5,-12.5),(12.5,12.5),(-12.5,12.5))]},
 # bus, wrapped behind CN1 so the order matches CN2
 t("SCL",.2,(-7.41,-1.5),(-8.7,-1.5),(-8.7,-2.12),(5.0,-2.12),(5.0,1.5),(7.41,1.5)),
 t("SDA",.2,(-7.41,-.5),(-9.2,-.5),(-9.2,-3.0),(5.6,-3.0),(5.6,.5),(7.41,.5)),
 t("P3V3",.25,(-7.41,.5),(-9.7,.5),(-9.7,-3.7),(6.2,-3.7),(6.2,-.5),(7.41,-.5)),
 # MCU taps
 t("SCL",.2,(0.4,-0.41),(0.4,-2.12)),
 t("SDA",.2,(-7.41,-.5),(-5.55,-.5),(-5.55,-1.37),(0,-1.37),(0,-0.41)),
 t("P3V3",.25,(-7.41,.5),(-5.4,.5),(-5.4,1.9),(-4.0,1.9),(-4.0,3.6),(-0.9,3.6)),
 t("P3V3",.2,(-0.9,3.6),(-0.4,3.6),(-0.4,2.41)), t("P3V3",.2,(-0.4,3.6),(-0.62,4.0),(-0.62,4.4)),
 # pull-ups behind the cuttable bridge between the two PU pads
 t("P3V3",.2,(-4.0,1.68),(-4.0,0.89)),  # the cuttable bridge across the chevron gap
 t("P3V3",.25,(-4.0,0.8),(-4.05,-.5),(-2.7,-.5),(-2.7,-.62)),
 # ground: ring, exposed pad, decoupling, address pads
 t("GND",.3,(-11,-2.8),(-11,11.4),(-10.6,11.8),(10.6,11.8),(11,11.4),(11,-2.8)),
 t("GND",.3,(-7.41,1.5),(-9.6,1.5),(-10.6,2.5),(-11,2.8)),
 t("GND",.3,(7.41,-1.5),(9.6,-1.5),(10.6,-2.5),(11,-2.8)),
 t("GND",.2,(0,1),(0,3.7),(0.22,4.0),(0.22,4.4)),
 t("GND",.3,(0.22,4.4),(0.22,5.0),(-1.2,5.0),(-1.2,11.8)),
 t("GND",.3,(3.7,6.95),(-1.2,6.95)),
 t("GND",.3,(5.68,9.8),(5.68,11.8)),
 t("ADDR3",.2,(0.4,2.41),(0.4,3.2),(0.9,3.7),(0.9,5.2),(0.6,5.5),(0.6,5.9)),
 t("ADDR2",.2,(0.8,2.41),(0.8,3.0),(2.15,4.35),(2.15,5.9)),
 t("ADDR1",.2,(1.41,1.8),(2.6,1.8),(3.7,2.9),(3.7,5.9)),
 t("UPDI",.2,(1.41,1.4),(3.8,1.4),(3.8,2.3),(4.475,2.975),(4.475,7.5),(0.6,7.5),(0.6,9.8)),
 t("ADDR0",.2,(1.41,1.0),(4.2,1.0),(4.2,2.1),(5.25,3.15),(5.25,5.9)),
 # A0 ground: in from the ring between the UPDI and 3V3 pads, over the UPDI feed
 t("GND",.25,(1.87,11.8),(1.87,8.0),(5.25,8.0),(5.25,6.95)),
 # programming 3V3 straight from the connector, not through the PU bridge
 t("P3V3",.25,(7.41,-.5),(8.8,-.5),(8.8,8.5),(3.14,8.5),(3.14,9.8)),
 t("ELECTRODE",.2,(-0.8,2.41),(-0.8,2.75),(-2.2,2.75)),
 {"op":"add","kind":"via","net":"ELECTRODE","layers":["front_conductor","back_conductor"],"diameter_mm":0.6,"drill_mm":0.3,"points":[{"x":-2.2,"y":2.75}]}]
with PCBBossClient.from_workspace(project=".", target="default") as c:
    c.route(edits=e[:1])
    r=c.place("poses",poses=poses)["result"]; print([i for i in r.get("issues",[]) if i.get("severity")=="error"])
    r=c.route(edits=e[1:])["result"]; print(r.get("needs_repair"), json.dumps(r.get("issues"))[:900], r["value"].get("status"))
