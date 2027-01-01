"""Outdoor light, surface relief and cut stone profiles. No reference pixels are used."""

import bpy
import photo_shapes as shapes


def illuminate(scene,sun,shade,strength):
    """Separate the sky seen through the lens from diffuse light entering the scene."""
    if strength<.32 or max(shade)<.10:return
    tree=scene.world.node_tree
    add=tree.nodes.new
    link=tree.links.new
    background=tree.nodes["Background"]
    sky=background.inputs[0].links[0].from_socket
    normal=next(node for node in tree.nodes if node.type=="TEX_COORD").outputs["Normal"]
    direction=add("ShaderNodeVectorMath")
    direction.operation="MULTIPLY"
    direction.inputs[1].default_value=(3.0,2.4,6.0)
    link(normal,direction.inputs[0])
    clouds=add("ShaderNodeTexNoise")
    clouds.inputs["Scale"].default_value=1.6
    clouds.inputs["Detail"].default_value=6
    clouds.inputs["Roughness"].default_value=.59
    link(direction.outputs[0],clouds.inputs["Vector"])
    edge=add("ShaderNodeMapRange")
    edge.interpolation_type="SMOOTHSTEP"
    edge.inputs[1].default_value=.515
    edge.inputs[2].default_value=.68
    edge.inputs[4].default_value=.72 if max(shade)-min(shade)<.21 else .38
    link(clouds.outputs["Fac"],edge.inputs[0])
    tint=add("ShaderNodeMixRGB")
    tint.inputs[2].default_value=(1.03,1.05,1.09,1)
    link(edge.outputs[0],tint.inputs[0])
    link(sky,tint.inputs[1])
    path=add("ShaderNodeLightPath")
    diffuse=add("ShaderNodeMixRGB")
    link(path.outputs["Is Diffuse Ray"],diffuse.inputs[0])
    link(tint.outputs[0],diffuse.inputs[1])
    diffuse.inputs[2].default_value=(.69,.75,.86,1)
    link(diffuse.outputs[0],background.inputs[0])
    background.inputs[1].default_value=strength*1.28
    sun.angle=.039 if max(shade)-min(shade)>.19 else .145
    sun.energy=strength*3.1
    sun.color=(1.,.923,.798)


def _surface(color,water):
    label="Outdoor."+("Water." if water else "Grass.")+color[1:]
    prior=bpy.data.materials.get(label)
    if prior and prior.get("relay_outdoor"):return prior
    m=bpy.data.materials.new(label)
    m["relay_outdoor"]=True
    m.use_nodes=True
    add=m.node_tree.nodes.new
    link=m.node_tree.links.new
    b=next(n for n in m.node_tree.nodes if n.type=="BSDF_PRINCIPLED")
    b.inputs["Roughness"].default_value=.129 if water else .93
    if water:
        b.inputs["IOR"].default_value=1.333
        b.inputs["Coat Weight"].default_value=.35
        b.inputs["Coat Roughness"].default_value=.095
    xyz=add("ShaderNodeNewGeometry").outputs["Position"]
    def grain(frequency,stretch):
        vec=add("ShaderNodeVectorMath")
        vec.operation="MULTIPLY"
        vec.inputs[1].default_value=(1,stretch,1)
        link(xyz,vec.inputs[0])
        noise=add("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value=frequency
        noise.inputs["Detail"].default_value=4.
        noise.inputs["Roughness"].default_value=.69
        link(vec.outputs[0],noise.inputs["Vector"])
        return noise.outputs["Fac"]
    coarse=grain(1.3 if water else 2.4,2 if water else 1)
    fine=grain(6.7 if water else 119.,4.7 if water else 1)
    tint=add("ShaderNodeValToRGB")
    shade=[(int(color[i:i+2],16)/255)**2.2 for i in [1,3,5]]
    for e,gain,loc in zip(tint.color_ramp.elements,(.14,.72) if water else (.38,1.58),(.25,.73)):
        e.position=loc
        e.color=(*[min(1,s*gain) for s in shade],1)
    mix=add("ShaderNodeMixRGB")
    mix.inputs[0].default_value=.23 if water else .54
    link(coarse,mix.inputs[1])
    link(fine,mix.inputs[2])
    link(mix.outputs[0],tint.inputs["Fac"])
    link(tint.outputs[0],b.inputs["Base Color"])
    last=None
    for noise,distance in ((coarse,.085 if water else .024),(fine,.029 if water else .014)):
        bump=add("ShaderNodeBump")
        bump.inputs["Strength"].default_value=.55 if water else .79
        bump.inputs["Distance"].default_value=distance
        link(noise,bump.inputs["Height"])
        if last is not None:link(last,bump.inputs["Normal"])
        last=bump.outputs["Normal"]
    link(last,b.inputs["Normal"])
    return m


def _cornice(name,points,color,thickness):
    transform,poly=shapes._plane(points,"horizontal")
    region=shapes._Region(poly)
    shape=shapes._Shape(name,"solid",transform,thickness,color)
    x,y,x1,y1=region.bounds
    shape.add("Backing","plaster",color,poly,.5*thickness,thickness,.002)
    for lower,upper,level in ((0,.12,.17),(.12,.21,.33),(.21,.56,.45),(.56,.64,.24),(.64,.77,.15),(.77,1,0)):
        for piece in region.cut(x,y+lower*region.h,x1,y+upper*region.h):
            shape.add("Moulding","plaster",color,piece,level*thickness,.5*thickness,.003)
    count=min(48,max(1,round(region.w/max(region.h*.63,.1))))
    width=region.w/count
    for j in range(count):
        for piece in region.cut(x+(j+.24)*width,y+.23*region.h,x+(j+.76)*width,y+.55*region.h):
            shape.add("Dentils","plaster",color,piece,.045*thickness,.45*thickness,.003)
    return shape.emit()


def plinth(name,points,color,thickness,ground):
    """Close small gaps between lower wall edges and the lot at fixed XY."""
    low=min(p.z for p in points)
    span=max(p.z for p in points)-low
    if span<.95 or len(points)>20:return
    for i,b in enumerate(points):
        a=points[i-1]
        if abs(a.z-b.z)>.62*(a-b).length or (a-b).length<.28:continue
        if max(a.z,b.z)>low+span*.24 or not .03<max(a.z,b.z)-ground<min(span*.25,.68):continue
        # Clip at the ground where just one of the two ends is above it.
        if a.z<ground:a=a.lerp(b,(ground-a.z)/(b.z-a.z))
        if b.z<ground:b=b.lerp(a,(ground-b.z)/(a.z-b.z))
        if (a-b).length<.07:continue
        c,d=b.copy(),a.copy()
        c.z=d.z=ground-.02
        if abs(a.x*b.y-b.x*a.y)<1e-4:continue
        shapes.build("solid",name+".Plinth"+str(i),[a,b,c,d],shapes._color(color,.74),min(thickness,.2),{})


def support(name,points,color,thickness,ground):
    """Provide short supports up to the underside of an observed raised planter."""
    low=min(p.z for p in points)
    if not .032<low-ground<.68:return
    pair=sorted(points,key=lambda p:p.z)[:2]
    span=pair[1]-pair[0]
    if span.length<.14 or abs(span.z)>.4*span.length:return
    for index,f in enumerate((.11,.89)):
        a,b=[pair[0].lerp(pair[1],f+u) for u in (-.055,.055)]
        if max(a.z,b.z)-ground>.72:continue
        c,d=b.copy(),a.copy()
        c.z=d.z=ground-.013
        shapes.build("solid",name+".Foot"+str(index),[a,b,c,d],shapes._color(color,.81),thickness,{})


def _double(name,points,color,t,options):
    from photo_glazing import _map
    transform,rim=shapes._plane(points,"horizontal")
    if len(rim)!=4 or any(shapes._turn(rim[i-2],rim[i-1],p)<=0 for i,p in enumerate(rim)):
        return shapes.build("door",name,points,color,t,options)
    i=max(range(4),key=lambda j:rim[(j+1)%4][0]-rim[j][0])
    quad=rim[i:]+rim[:i]
    shape=shapes._Shape(name,"door",transform,t,color)
    def rect(a,b,c,d):
        return [_map(quad,u,v) for u,v in [(a,b),(c,b),(c,d),(a,d)]]
    shape.add("Shadow","paint",shapes._color(color,.43),quad,t*.71,t,0)
    for x in (0.,.5):
        shape.add("Leaf","paint",color,rect(x+.004,.01,x+.496,.996),t*.37,t*.71,.003)
        for bottom,top in ((.08,.38),(.44,.94)):
            outer=rect(x+.051,bottom,x+.449,top)
            for inset,front,gain in ((.011,.18,.85),(.026,.06,1.05),(.043,.21,.76)):
                inner=rect(x+.051+inset,bottom+inset*.65,x+.449-inset,top-inset*.65)
                for j,p in enumerate(outer):
                    shape.add("Profile","paint",shapes._color(color,gain),
                        [outer[j-1],p,inner[j],inner[j-1]],front*t,t*.37,.0015)
                outer=inner
            shape.add("Panel","paint",shapes._color(color,.96),outer,t*.28,t*.37,.003)
    return shape.emit()


def build(name,points,color,thickness,options,spec):
    finish=spec["finish"]
    if finish=="double-door":return _double(name,points,color,thickness,options)
    if finish=="cornice":return _cornice(name,points,color,thickness)
    if finish not in ("water","grass"):raise ValueError("Unsupported ground finish")
    objects=shapes.build("solid",name,points,color,thickness,options)
    material=_surface(color,finish=="water")
    for obj in objects:
        obj.data.materials[0]=material
        obj["outdoor_finish"]=finish
    return objects
