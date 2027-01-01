"""Build a corner bench and a rectangular dining set using a model proposal in metres.
Local frame: corner (0,0), wall along +X, room towards -Y. Chair yaw 0 faces +Y.
Materials supplied by the caller: oak, frame, seat, steel, diffuser.
"""
from math import cos, sin, radians, isfinite
from copy import deepcopy
from mathutils import Vector


def fit(proposal, bay, sill, ceiling):
    d = deepcopy(proposal)
    t, b, p = d["table"], d["bench"], d["pendant"]
    length, depth, height = t["size"]
    if not (1.2 <= length <= 4 and .65 <= depth <= 1.5 and .65 <= height <= .9 and
            .32 <= b["seatHeight"] < height-.18 and .3 <= b["seatDepth"] <= .75):
        raise ValueError("Check table and seating proportions")
    front = sorted((c for c in d["chairs"] if c["yaw"] == 0), key=lambda c: c["center"][0])
    end = [c for c in d["chairs"] if c["yaw"] == 90]
    if not front or len(front) + len(end) != len(d["chairs"]) or len(end)>1 or length < len(front)*.52:
        raise ValueError("Expected a row of chairs and at most one right end chair, minimum pitch 52 cm")
    b["backTop"] = min(b["backTop"], sill-.06)
    if b["backTop"] <= b["seatHeight"]+.15:
        raise ValueError("Bench back does not clear sill")
    b["seatDepth"] = min(b["seatDepth"], .45)
    x = max(b["seatDepth"]+.085+length/2, t["center"][0])
    y = -b["seatDepth"]-.045-depth/2
    if not isfinite(x) or x + length/2 + (.55 if end else .08) > bay:
        raise ValueError("Table or end chair exceeds available bay")
    t["center"] = [x, y]
    b["length"] = min(b["length"], x+length/2+.065)
    b["returnLength"] = min(b["returnLength"], abs(y)+depth/2+.2)
    if b["length"] < x or b["returnLength"] < -y:
        raise ValueError("Bench does not face table")
    pitch = min(.60, length/len(front))
    for i, c in enumerate(front):
        c["center"] = [x + (i-(len(front)-1)/2)*pitch, y-depth/2-.155]
    for c in end:
        c["center"] = [x+length/2+.215, y]
    p["center"] = [x, y, min(ceiling-.2, max(height+.94, p["center"][2]))]
    if p["length"] > length or p["center"][2] < height+.72:
        raise ValueError("Check pendant clearance")
    return d


def build(kit, d, ceiling):
    t, bench, pendant = d["table"], d["bench"], d["pendant"]
    x, y = t["center"]
    l, w, h = t["size"]
    def wood(g, n, pos, size, mat="oak", radius=.004, solid=True):
        return kit.box(g,n,pos,size,mat,collision=solid,bevel=radius,uv_scale=2.15)
    def steel(g, n, pos, size):
        return kit.box(g,n,pos,size,"steel",collision=True,bevel=.003)
    wood("Table","Top",(x,y,h-.022),(l,w,.044),radius=.006)
    for sign in (-1,1):
        a = x+sign*(l/2-.23)
        for leg in (-1,1):
            steel("Table","Post",(a,y+leg*(w/2-.065),(h-.045)/2),(.085,.048,h-.045))
        steel("Table","Sled",(a,y,.024),(.085,w-.08,.048))
        steel("Table","Brace",(a,y,h-.079),(.085,w-.08,.064))
    length, depth, top, seat = (bench[key] for key in ("length","seatDepth","backTop","seatHeight"))
    ret = bench["returnLength"]
    wood("Bench","Seat",(length/2,-depth/2-.018,seat-.023),(length,depth,.046))
    wood("Bench","Return",(depth/2+.018,-(ret+depth+.02)/2,seat-.023),(depth,ret-depth-.02,.046))
    for i in range(2):
        z = seat+.05+(top-seat-.05)*(i+.5)/2
        bh = (top-seat-.05)/2-.001
        wood("Bench","Back",(length/2,-.062+(z-seat)*.122,z),(length,.04,bh)).rotation_euler.x=-.121
        wood("Bench","Wing",(.083-(z-seat)*.122,-(ret+.082)/2,z),(.04,ret-.082,bh)).rotation_euler.y=-.121
    for a in (.28,length/2,length-.23):
        for v in (.10,depth-.06):
            steel("Bench","Post",(a,-v,(seat-.046)/2),(.073,.041,seat-.046))
        steel("Bench","Foot",(a,-depth/2,.017),(.073,depth-.05,.034))
    for v in (depth+.12,ret-.08):
        for a in (.08,depth-.07):
            steel("Bench","Foot",(a,-v,(seat-.046)/2),(.038,.088,seat-.046))
        steel("Bench","Heel",(depth/2,-v,.018),(depth-.08,.088,.036))

    for j,c in enumerate(d["chairs"]):
        g = "Chair_%02d" % (j+1)
        a = radians(c["yaw"])
        def point(u,v,z):
            return Vector((c["center"][0]+u*cos(a)-v*sin(a),c["center"][1]+v*cos(a)+u*sin(a),z))
        def beam(p1,p2,thickness=.031):
            u,v = point(*p1),point(*p2)
            obj = wood(g,"Stile",(u+v)/2,(thickness,.033,(v-u).length),"frame",.003)
            obj.rotation_euler = (v-u).to_track_quat("Z","Y").to_euler()
        for side in (-1,1):
            beam((side*.19,.207,.006),(side*.184,.16,.421))
            beam((side*.2,-.25,.006),(side*.184,-.183,.41))
            beam((side*.184,-.183,.40),(side*.218,-.285,.84),.028)
            beam((side*.19,-.215,.26),(side*.19,.176,.26),.018)
            wood(g,"Rail",point(side*.186,-.01,.383),(.032,.39,.064),"frame").rotation_euler.z=a
            wood(g,"Apron",point(0,side*.174,.382),(.37,.03,.067),"frame").rotation_euler.z=a
        kit.box(g,"Cushion",point(0,0,.443),(.414,.394,.071),"seat",collision=True,bevel=.03).rotation_euler.z=a
        verts, faces = [], []
        for i in range(15):
            f=(i-7)/7
            for z in (.655,.835):
                verts.append(point(f*(.196+(z-.655)*.092),-.283+(.835-z)*.23+.038*(f*f-1),z+.004*f*f))
            if i:
                k=2*i
                faces.append((k-2,k,k+1,k-1))
        obj = kit.mesh(g,"CurvedBack",verts,faces,"frame",collision=True,smooth=True)
        uv = obj.data.uv_layers.new(name="UVMap")
        for i,loop in enumerate(obj.data.loops):
            v=loop.vertex_index
            uv.data[i].uv=(v//2*.02+.148*j,.11*(v%2)+.18*j)
        obj.modifiers.new("Board","SOLIDIFY").thickness=.019
        mod=obj.modifiers.new("Edge radius","BEVEL")
        mod.width,mod.segments=.003,3

    a,b,z = pendant["center"]
    span = pendant["length"]
    for end in (-1,1):
        u=a+end*span*.39
        kit.bar("Pendant","Wire",(u,b,z),(u,b,ceiling),.002,"steel")
        kit.bar("Pendant","Mount",(u,b,ceiling-.015),(u,b,ceiling),.016,"steel")
    kit.box("Pendant","Rail",(a,b,z),(span,.083,.05),"steel",bevel=.004)
    wood("Pendant","Cap",(a,b,z+.044),(span-.004,.081,.043),"frame",.003,False)
    kit.box("Pendant","Strip",(a,b,z-.029),(span-.027,.066,.01),"diffuser",bevel=.003)
