# one-off generator of the static background for the "הפגנות הימין" template (black + glowing red corner streaks)
import cairocffi as cairo, cv2, numpy as np, sys
W,H=1080,1920
s=cairo.ImageSurface(cairo.FORMAT_RGB24,W,H); c=cairo.Context(s)
g=cairo.RadialGradient(W/2,H*0.45,100,W/2,H*0.5,H*0.75); g.add_color_stop_rgb(0,0.035,0.004,0.004); g.add_color_stop_rgb(1,0,0,0)
c.set_source(g); c.paint()
def streaks(c, lines):
    for (x1,y1,x2,y2,w,a) in lines:
        c.set_source_rgba(1,0.12,0.12,a); c.set_line_width(w); c.set_line_cap(cairo.LINE_CAP_ROUND)
        c.move_to(x1,y1); c.line_to(x2,y2); c.stroke()
import random; random.seed(7)
L=[]
def corner(cx,cy,dx,dy):
    # diagonal slashes near a corner: (dx,dy) is the direction along the slash
    for k in range(7):
        d=random.uniform(80,470); ln=random.uniform(140,420); w=random.choice([2,3,4,7,12]); a=random.uniform(0.35,0.95)
        px,py=cx+(-dy)*d*(1 if cx==0 else -1)*0, cy
        # start on the edge, offset along it
        if cx==0: sx,sy=-20, cy+(d if cy==0 else -d)
        else: sx,sy=W+20, cy+(d if cy==0 else -d)
        L.append((sx,sy,sx+dx*ln,sy+dy*ln,w,a))
corner(0,0,0.72,-0.69); corner(W,0,-0.72,-0.69); corner(0,H,0.72,0.69); corner(W,H,-0.72,0.69)
streaks(c,L)
buf=np.frombuffer(s.get_data(),np.uint8).reshape(H,W,4)[:,:,:3].copy()
small=cv2.resize(buf,(W//4,H//4),interpolation=cv2.INTER_AREA)
glow=cv2.resize(cv2.GaussianBlur(small,(0,0),9),(W,H))
out=cv2.add(buf,cv2.addWeighted(glow,1.6,glow,0,0))
cv2.imwrite(sys.argv[1],out)
