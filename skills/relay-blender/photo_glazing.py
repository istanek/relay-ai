"""Exterior joinery for observed architectural openings on a planar facade.

Coordinates in an opening run from its bottom left across the width and up
the height. The four measured corners map that pattern onto the facade.
Every pane, rail and frame is mesh geometry. Gaps between bays are empty.
"""
import math
import re

import photo_shapes as ps


def _intervals(count, gap):
    """Include both measured outside edges with masonry between openings."""
    pitch = 1 / (count - gap)
    return [(i*pitch, (i+1-gap)*pitch) for i in range(count)]


def _map(quad, x, y):
    bl, br, tr, tl = quad
    return ps._lerp(ps._lerp(bl, br, x), ps._lerp(tl, tr, x), y)


def _opening(shape, quad, rows, cols, spec, depth):
    a,b,c,d = quad
    w = .5*(math.dist(a,b)+math.dist(c,d))
    h = .5*(math.dist(b,c)+math.dist(d,a))
    smallest = min(w,h)
    frame = min(.128, .125*smallest)
    sill = min(.078, .058*smallest)
    arched, transom = spec.get("arched"), spec.get("transom")
    spring = h - min(.46*h, .5*w)
    if transom:
        spring = .14*h

    def profile(inset):
        x,y = w-inset,sill+inset
        if not arched:
            return [(inset,y),(x,y),(x,h-inset),(inset,h-inset)]
        # The horizontal and vertical radii shrink together, keeping the
        # spring line aligned through all the stepped sections of the arch.
        level = max(spring,sill+frame+.012*smallest)
        arc = [(w*.5+(w*.5-inset)*math.cos(i*math.pi/16),
                level+(h-level-inset)*math.sin(i*math.pi/16)) for i in range(17)]
        return [(inset,y),(x,y),*arc]

    def solid(label,preset,shade,poly,front,back,bevel=.001):
        points = [_map(quad,x/w,y/h) for x,y in poly]
        shape.add(label,preset,shade,points,front*depth,back*depth,
                  min(bevel,(back-front)*depth*.24))

    color = shape.color
    shade = lambda factor: ps._color(color,factor)
    outer = profile(0)
    for label,extent,factor,start in [
            ("Casing",.31,.91,.12),("Moulding",.49,1.08,.055),
            ("Rebate",.64,.52,.45),("Bead",.92,1.04,.235),
            ("Gasket",1,.27,.54)]:
        inner = profile(extent*frame)
        for i,p in enumerate(outer):
            solid(label,"paint",shade(factor),[outer[i-1],p,inner[i],inner[i-1]],start,1,.0024)
        outer = inner
    solid("Sill","paint",shade(1.05),[(0,.36*sill),(w,.36*sill),(w,sill),(0,sill)],0,1,.003)
    solid("Drip","paint",shade(.67),[(0,0),(w,0),(w,.36*sill),(0,.36*sill)],.17,1)
    light = ps._Region(outer)
    x0,y0,x1,y1 = light.bounds
    # Bare glass picks up light from the world and nearby geometry. A
    # recessed backing limits what can be inferred about the unseen room.
    palette = ("#4a5556","#394956","#445865","#485354")
    if spec.get("curtains"):
        palette = ("#91a1ac","#86979e","#95a3a4")
    solid("Recess.Glass","paint",shape.random.choice(("#292723","#272b2c","#22262c")),
          outer,.96,1,0)
    if spec.get("curtains"):
        # Narrow folds sit behind the glazing, clear of the pane and wall.
        for side in (-1,1):
            center = x1 if side==1 else x0
            width = light.w*shape.random.uniform(.30,.44)
            for i in range(12):
                edges = sorted((center-side*i*width/12,center-side*(i+1)*width/12))
                for poly in light.cut(edges[0],y0,edges[1],y1):
                    solid("Curtain","fabric","#eee9d9",poly,.75+.095*(i%2),.94,.008)
    xs = [x0+light.w*i/cols for i in range(cols+1)]
    ys = [y0+light.h*i/rows for i in range(rows+1)]
    if arched and not transom and rows==2:
        ys[1] = spring
    half = min(.017,.021*smallest,.078*light.w/cols,.078*light.h/rows)
    for i,(l,r) in enumerate(zip(xs,xs[1:])):
        left = l if not i else l+half
        right = r if i==cols-1 else r-half
        for j,(bot,top) in enumerate(zip(ys,ys[1:])):
            bottom = bot if not j else bot+half
            upper = top if j==rows-1 else top-half
            for poly in light.cut(left,bottom,right,upper):
                solid("Glass","glass",shape.random.choice(palette),poly,.62,.70,.0005)
            if j:
                for poly in light.cut(left,bot-half,right,bot+half):
                    solid("Transom","paint",shade(.99),poly,.26,.74,.002)
                for poly in light.cut(left,bot-.6*half,right,bot+.6*half):
                    solid("Rail","paint",shade(1.07),poly,.185,.26,.001)
        if i:
            for poly in light.cut(l-half,y0,l+half,y1):
                solid("Mullion","paint",shade(1.05),poly,.22,.74,.002)
    # All instances in a bank share mesh batches by finish. Their tiny
    # variations remain stable across rebuilds of the same draft.


def build(name, points, color, size, options, spec):
    """Emit exterior frames. A grid counts separate wall openings, not lights."""
    if not isinstance(spec,dict) or any(
            k not in ("grid","arched","curtains","transom") or type(v) is not bool
            for k,v in spec.items()):
        raise ValueError("Invalid exterior glazing flags")
    if (not isinstance(name,str) or not name.strip() or len(name.encode("utf8"))>180 or "\0" in name
            or not isinstance(color,str) or not re.fullmatch("#[0-9a-fA-F]{6}",color)
            or type(size) not in (int,float) or not .002<=size<=8):
        raise ValueError("Invalid exterior glazing parameters")
    if (not isinstance(options,dict) or set(options)-{"direction","count","rows","cols"}
            or options.get("direction","horizontal") not in ps._ANGLES
            or any(type(v) is not int or not 1<=v<=64 for k,v in options.items() if k!="direction")):
        raise ValueError("Invalid glazing divisions")
    grid = spec.get("grid",False)
    rows = options.get("rows",options.get("count",1 if grid else 2))
    cols = options.get("cols",1 if grid else 2)
    if rows*cols>(64 if grid else 256):
        raise ValueError("Too many exterior openings or lights")
    basis, outline = ps._plane(points,"horizontal")
    # Preserve a specific traced polygon such as a dormer or a fanlight.
    if len(outline)!=4 or any(ps._turn(outline[i-2],outline[i-1],p)<=0 for i,p in enumerate(outline)):
        return ps.build("window",name,points,color,size,options)
    first = max(range(4),key=lambda j:outline[(j+1)%4][0]-outline[j][0])
    quad = outline[first:]+outline[:first]
    facing = abs(basis.to_3x3().col[2].dot(basis.translation.normalized()))
    # The parent offset is along the camera ray, whereas relief is along
    # the facade normal. Preserve the separation even at grazing angles.
    depth = min(size,.05*max(.01,facing))
    shape = ps._Shape(name,"window",basis,depth,color)
    if grid:
        for left,right in _intervals(cols,.30):
            for bottom,top in _intervals(rows,.34):
                bay = [_map(quad,x,y) for x,y in ((left,bottom),(right,bottom),(right,top),(left,top))]
                _opening(shape,bay,2,2,spec,depth)
    else:
        _opening(shape,quad,rows,cols,spec,depth)
    return shape.emit()
