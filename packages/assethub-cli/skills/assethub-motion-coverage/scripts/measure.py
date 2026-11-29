"""Orthographic ray coverage of named limb sections in a clean GLB reimport."""
import hashlib
import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Euler, Vector
from mathutils.bvhtree import BVHTree

asset, request, output = map(Path, sys.argv[-3:])

spec = json.loads(request.read_text())
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(asset))
objects = list(bpy.context.scene.objects)
widgets = {bone.custom_shape for obj in objects if obj.type == 'ARMATURE' for bone in obj.pose.bones}
meshes = [obj for obj in objects if obj.type == 'MESH' and obj not in widgets]

def positions(obj, evaluated=False):
    if evaluated:
        obj = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    coords = np.empty(len(obj.data.vertices) * 3, dtype=np.float32)
    obj.data.vertices.foreach_get('co', coords)
    matrix = np.array(obj.matrix_world)
    return coords.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]
rig, = [obj for obj in objects if obj.type == 'ARMATURE']
body, = [obj for obj in meshes if obj.name.startswith(spec['bodyPrefix'])]
by_name = {obj.name: obj for obj in meshes}
rest = {obj.name: positions(obj) for obj in meshes}
height = float(np.ptp(np.concatenate(list(rest.values()))[:,2]))
scene = bpy.context.scene
width, rows = spec['size']
triangles = {}
for obj in meshes:
    obj.data.calc_loop_triangles()
    triangles[obj.name] = [tuple(tri.vertices) for tri in obj.data.loop_triangles]

def action(clip, frame):
    data = rig.animation_data
    data.action = None
    for lane in data.nla_tracks:
        lane.mute = True
        if lane.name == spec.get('clipTrack', 'AHubCharacterFinish_' + clip):
            strip = lane.strips[0]
            data.action = strip.action
            if strip.action_slot:
                data.action_slot = strip.action_slot
    assert data.action is not None, clip
    scene.frame_set(frame)

def world_bone(name):
    return rig.matrix_world @ rig.pose.bones[name].head

def evaluate(frame, camera, retain_samples):
    action(spec['clip'], frame)
    posed = {obj.name: positions(obj, True) for obj in meshes}
    trees = {name: BVHTree.FromPolygons(points.tolist(), triangles[name], all_triangles=True)
             for name, points in posed.items()}
    rotation = Euler(camera['rotation']).to_matrix()
    pivot = Vector(camera['position'])
    u, v, direction = [rotation @ Vector(vector) for vector in ((1,0,0),(0,1,0),(0,0,-1))]
    pitch = camera['scale'] / max(width, rows)

    def project(point):
        delta = point - pivot
        return delta.dot(u)/pitch+width/2, delta.dot(v)/pitch+rows/2

    reports, retained = {}, {}
    for region in spec['regions']:
        key, owner = region['name'], region['owner']
        a, b = [world_bone(name) for name in region['bones']]
        a, b = a.lerp(b, region['span'][0]), a.lerp(b, region['span'][1])
        axis = b-a
        radius = region['radius']*height
        ax,ay = project(a)
        bx,by = project(b)
        pad = radius/pitch
        total = absent = 0
        exposed = []
        for iy in range(max(0,math.floor(min(ay,by)-pad)), min(rows, math.ceil(max(ay,by)+pad))):
            line = pivot+v*((iy+.5-rows/2)*pitch)
            for ix in range(max(0,math.floor(min(ax,bx)-pad)), min(width, math.ceil(max(ax,bx)+pad))):
                origin = line+u*((ix+.5-width/2)*pitch)
                hit, _, _, distance = trees[body.name].ray_cast(origin, direction)
                if hit is None:
                    continue
                along=(hit-a).dot(axis)/axis.length_squared
                if not (0 <= along <= 1) or (hit-a-axis*along).length > radius:
                    continue
                own_hit,_,face,own_distance = trees[owner].ray_cast(origin, direction)
                # Another garment in front of the body already protects this pixel.
                if any(0 <= other_distance < distance
                       for name in trees if name not in (owner,body.name)
                       if (other_distance := trees[name].ray_cast(origin,direction)[3]) is not None):
                    continue
                total+=1
                if own_hit is None:
                    absent+=1
                    continue
                if own_distance-distance > spec['depthTolerance']*height:
                    exposed.append((ix,rows-1-iy,face,(own_distance-distance)/height))
        reports[key]={'bodyPixels':total, 'ownerAbsentPixels':absent,
                      'bodyInFrontPixels':len(exposed),
                      'maxDepthFraction':max((item[3] for item in exposed),default=0.0),
                      'examples':sorted(exposed,key=lambda item:-item[3])[:12]}
        retained[key]=exposed if retain_samples else []
    return reports,retained


def measure():
    frames=[]
    for view, camera in spec['views'].items():
        for frame in spec['frames']:
            report,_=evaluate(frame,camera,False)
            frames.append({'view':view,'frame':frame,'regions':report})
    with asset.open('rb') as handle:
        asset_hash=hashlib.file_digest(handle,'sha256').hexdigest()
    output.write_text(json.dumps({'inputSha256':asset_hash, 'methodSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'requestSha256':hashlib.sha256(request.read_bytes()).hexdigest(),'frames':frames},indent=2))

if __name__=='__main__':
    measure()
