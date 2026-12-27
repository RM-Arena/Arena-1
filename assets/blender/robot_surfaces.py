"""Mesh-only machining and contact shading for built-in robot assemblies.

The glTFs are untextured. One RGB vertex attribute carries occlusion, which is
folded into the existing per-joint colour stream by the viewer. Cast short
rays only against the same rigid assembly so moving a joint cannot leave a
baked shadow behind. No UV unpack or runtime screen-space pass is required.
"""
from mathutils.bvhtree import BVHTree


def component_geometry(name,size,pos,material,parent,bevel,segments=0,rotation=(0,0,0)):
    """Generate a filleted solid without evaluating the entire scene per bolt."""
    bm=bmesh.new()
    if segments:
        r,h=size
        bmesh.ops.create_cone(bm,cap_ends=True,cap_tris=False,segments=segments,
                              radius1=r,radius2=r,depth=h)
        width=min(bevel,h*.21,r*.14)
        edges=[e for e in bm.edges if abs(e.verts[0].co.z-e.verts[1].co.z)<1e-8]
    else:
        bmesh.ops.create_cube(bm,size=1.)
        bmesh.ops.scale(bm,vec=Vector(size),verts=bm.verts[:])
        width=min(bevel,min(size)*.48)
        edges=bm.edges[:]
    if width>0:
        bmesh.ops.bevel(bm,geom=edges,offset=width,segments=1 if width<=.002 else 2,
                        affect='EDGES',clamp_overlap=True)
    bm.normal_update()
    for face in bm.faces:
        face.smooth=bool(segments and abs(face.normal.z)<.2)
    mesh=bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj=bpy.data.objects.new(name,mesh)
    bpy.context.collection.objects.link(obj)
    obj.parent=parent
    obj.location=pos
    obj.rotation_euler=rotation
    mesh.materials.append(material)
    return obj


def contact_surface_owner(node):
    while node.parent:
        if node.name in ('Chassis','DroneBody','Hangar','GunPitch','Turret','GunElevator','LauncherModule',
                         'FieldInteractionModule','ReaderLift','PositioningModule','LocatorMast'):
            return node
        if node.name.startswith(('Leg','Wheel_','Suspension_','SteerModule_','Kingpin_','Rotor_','FoldMast_',
                                 'CarriedUnit','ArmSlew','ArmLift','ArmSlide_','ArmMastStage','ArmReach','ArmWrist',
                                 'Aux_Arm','GripperJaw','Aux_Gripper')):
            return node
        node=node.parent
    return node


def bake_contact_shading(name):
    import os
    if not (name.startswith('robot-') and '-spec' in name or name.startswith('drone-')):
        return
    options=EXPORT_OPTIONS.setdefault(name,{})
    options.update(export_texcoords=False)
    samples=int(os.environ.get('RMUC_ROBOT_AO_SAMPLES', '9'))
    if samples<=0:return
    options.update(export_vertex_color='ACTIVE',export_all_vertex_colors=False)
    bpy.context.view_layer.update()
    groups={}
    for obj in bpy.context.scene.objects:
        if obj.type!='MESH' or obj.name.startswith('ArmorDigit'):continue
        groups.setdefault(contact_surface_owner(obj),[]).append(obj)
    reach=.009 if name.startswith('drone-') else .043
    # Deterministic cosine-weighted hemisphere. A small normal offset prevents
    # rays originating on a flange from self-shadowing its own outer face.
    rays=[]
    for i in range(samples):
        r=math.sqrt((i+.5)/samples);a=i*2.39996323
        rays.append((r*math.cos(a),r*math.sin(a),math.sqrt(1-r*r)))
    for owner,parts in groups.items():
        vertices,faces=[],[]
        for obj in parts:
            off=len(vertices)
            matrix=obj.matrix_world.copy()
            vertices.extend(matrix@v.co for v in obj.data.vertices)
            faces.extend(tuple(i+off for i in f.vertices) for f in obj.data.polygons)
        if not faces:continue
        bvh=BVHTree.FromPolygons(vertices,faces)
        for obj in parts:
            data=obj.data
            layer=data.color_attributes.new(name='Contact',type='FLOAT_COLOR',domain='POINT')
            data.color_attributes.active_color=layer
            no_shade=any(m.name.startswith(('TeamGlow','TeamNavigation','CameraLens','StatusWhite','DotMatrixMask','SensorGlass'))
                         for m in obj.data.materials if m)
            matrix=obj.matrix_world.copy()
            normal=matrix.to_3x3().inverted_safe().transposed()
            values=[]
            for v in data.vertices:
                amount=0.
                if not no_shade:
                    up=(normal@v.normal).normalized()
                    origin=matrix@v.co+up*reach*.009
                    u=up.orthogonal().normalized()
                    w=up.cross(u)
                    for a,b,c in rays:
                        dist=bvh.ray_cast(origin,u*a+w*b+up*c,reach)[3]
                        if dist is not None:
                            amount+=1.-(dist/reach)**.68
                visibility=max(.29,1.-.90*amount/samples)
                values.extend((visibility,visibility,visibility,1.))
            layer.data.foreach_set('color',values)
    print('ROBOT AO',name,len(groups),'rigid assemblies',samples,'samples',flush=True)


class AssemblyBounds:
    """Project real vertices of each rigid group, never rotated object boxes.

    A 45-degree drive pod otherwise includes the empty corners of its local
    bounding box. Cache points in their moving frame and re-evaluate only the
    group transforms for each sampled pose. Built with Blender's bundled NumPy.
    """
    def __init__(self, objects):
        import numpy as np
        bpy.context.view_layer.update()
        groups={}
        for obj in objects:
            if obj.type!='MESH': continue
            p=obj.parent
            while p and p.parent:
                if (p.name.startswith(('ArmorMount_','InspectionRail_','ReceiverSection_'))
                        or contact_surface_owner(p)==p):
                    break
                p=p.parent
            frame=p or obj
            m=frame.matrix_world.inverted_safe()@obj.matrix_world
            v=np.empty(len(obj.data.vertices)*3,dtype=np.float32)
            obj.data.vertices.foreach_get('co',v)
            a=np.asarray(m)
            groups.setdefault(frame,[]).append(v.reshape(-1,3)@a[:3,:3].T+a[:3,3])
        self.parts=[(node,np.ascontiguousarray(np.vstack(parts).T)) for node,parts in groups.items()]

    def bounds(self):
        import numpy as np
        bpy.context.view_layer.update()
        lo=np.full(3,np.inf)
        hi=-lo
        for node,points in self.parts:
            a=np.asarray(node.matrix_world)
            p=a[:3,:3]@points
            lo=np.minimum(lo,p.min(axis=1)+a[:3,3])
            hi=np.maximum(hi,p.max(axis=1)+a[:3,3])
        return lo.tolist(),hi.tolist()

    def size(self):
        lo,hi=self.bounds()
        return [b-a for a,b in zip(lo,hi)]


def verify_flank_storage(d):
    """Width alone is insufficient if the parked links occupy a side panel."""
    bpy.context.view_layer.update()
    def tree(nodes):
        vertices,faces=[],[]
        for obj in nodes:
            if obj.type!='MESH':continue
            off=len(vertices)
            m=obj.matrix_world.copy()
            vertices.extend(m@v.co for v in obj.data.vertices)
            faces.extend(tuple(off+i for i in f.vertices) for f in obj.data.polygons)
        return BVHTree.FromPolygons(vertices,faces)
    moving=[]
    for node in bpy.context.scene.objects:
        if node.parent and node.parent.name=='Chassis' and node.name.startswith(('Wheel_','Leg')):
            moving.extend(node.children_recursive)
        if node.name.startswith(('HipMotor','HipBlock','HipJointStator','HipMountPlate')):
            moving.append(node)
    links=tree(moving)
    for face in (1,3):
        parts=bpy.data.objects['ArmorMount_'+str(face)].children_recursive
        if links.overlap(tree(parts)):
            raise ValueError(f"{d['slot']} transport carrier {face} intersects wheel or leg")
