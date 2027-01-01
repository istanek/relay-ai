"""Local worker for a trusted, isolated OpenCV and ONNX installation. No network."""
import hashlib
import json
from pathlib import Path
import struct
import sys

DEPTH="afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c"
MATCHER="575e1746138204e19027cb37541cd840c7fc9f2c932b844e9685354a3913bda1"

def checked(path, expected):
    with path.open("rb") as f:
        if hashlib.file_digest(f,"sha256").hexdigest()!=expected:
            raise ValueError("Vision model checksum mismatch")
    return path

def learned(a,b,path):
    import onnxruntime as rt
    options=rt.SessionOptions()
    options.log_severity_level=3
    options.intra_op_num_threads=6
    session=rt.InferenceSession(str(checked(path,MATCHER)),options,providers=["CPUExecutionProvider"])
    ratio=np.mean([v.shape[0]/v.shape[1] for v in (a,b)])
    w=round(864/max(1,ratio)/32)*32
    h=round(w*ratio/32)*32
    batch=np.stack([cv2.resize(v,(w,h),interpolation=cv2.INTER_AREA)[:,:,::-1] for v in (a,b)])
    batch=np.ascontiguousarray(batch.transpose(0,3,1,2),dtype=np.float32)/255
    k,m,s=session.run(None,{"images":batch})
    p=np.column_stack([k[0,m[:,1]],k[1,m[:,2]]])
    return ((p[np.argsort(-s)]+.5)/[w,h,w,h]).clip(0,1).tolist()

def relative(image,home,folder,stem):
    from photo_depth import predict_depth
    depth,details=predict_depth(image,checked(home/"depth.onnx",DEPTH))
    name=stem+"-depth.png"
    pixels=np.rint(depth*65535).astype(np.uint16)
    with (folder/name).open("xb") as f:
        f.write(cv2.imencode(".png",pixels)[1])
    details["file"]=name
    details["grid"]=cv2.resize(depth,(48,36),interpolation=cv2.INTER_AREA).round(4).tolist()
    return depth,details

def analyze(home,folder,config,primary,other):
    from photo_segments import analyze_image
    from photo_depth import summarize_depth
    objects=config["objects"]
    a,depth=relative(primary,home,folder,"primary")
    data=analyze_image(primary,objects,a)
    data["objectDepth"]=summarize_depth(a,data["segments"],objects)
    data.update(depth=depth,source=config["source"],width=primary.shape[1],height=primary.shape[0])
    mask=np.zeros(a.shape,np.uint8)
    for i,seg in enumerate(data["segments"]):
        if seg["accepted"]:
            pts=np.asarray(seg["contour"])*[mask.shape[1],mask.shape[0]]
            cv2.fillPoly(mask,[np.int32(pts)],i+1)
    with (folder/"labels.png").open("xb") as f:
        f.write(cv2.imencode(".png",mask)[1])
    if other is None:return data
    from photo_stereo import match_pair, verify_matches
    b,second=relative(other,home,folder,"alternate")
    sparse=match_pair(primary,other)
    learned_pairs=learned(primary,other,home/"matcher.onnx")
    dense=verify_matches(learned_pairs,primary.shape,other.shape)
    pair=max([dense,sparse],key=lambda p:(p["accepted"],len(p["pairs"])))
    h,w=a.shape
    samples=[float(a[min(int(v*h),h-1),min(int(u*w),w-1)]) for u,v,_,_ in pair["pairs"]]
    data["stereo"]={**pair,"method":"ALIKED+LightGlue" if pair is dense else "SIFT",
       "relative":samples,
       "traditional":len(sparse["pairs"]),"learned":len(dense["pairs"]),"learnedRaw":len(learned_pairs),
       "secondary":config["secondary"],"otherAspect":other.shape[1]/other.shape[0],"depth":second}
    return data

def packet():
    size=struct.unpack(">I",sys.stdin.buffer.read(4))[0]
    if size>24*1024*1024:raise ValueError("Packet too large")
    buf=sys.stdin.buffer.read(size)
    if len(buf)!=size:raise ValueError("Packet truncated")
    return buf

def image(buf):
    if not buf:return None
    if not buf.startswith(b"\x89PNG\r\n\x1a\n") or not all(8<=v<=1280 for v in struct.unpack(">II",buf[16:24])):
        raise ValueError("Expected bounded normalized image")
    return cv2.imdecode(np.frombuffer(buf,np.uint8),cv2.IMREAD_COLOR)

if __name__=="__main__":
    stage,directory,destination=sys.argv[1:]
    home=Path(directory).resolve()
    sys.path[:0]=[str(Path(__file__).parent.resolve()),str(home/"packages")]
    import numpy as np
    import cv2
    cv2.setNumThreads(3)
    cv2.setRNGSeed(97)
    config=json.loads(packet())
    if stage=="analyze":
        result=analyze(home,Path(destination),config,image(packet()),image(packet()))
    elif stage=="pose":
        from photo_stereo import solve_pose
        args=(config["pairs"],np.asarray([p if p is not None else (np.nan,)*3 for p in config["xyz"]],float),
              config["otherAspect"],config.get("bounds"))
        result=dict(solve_pose(*args),method="mesh")
        if not result["accepted"] and config.get("primary") and config.get("relative"):
            from photo_depth_pose import depth_pose
            trial=depth_pose(*args,config["relative"],config["primary"])
            if trial["accepted"]:
                result=dict(trial,meshAttempt=result)
            else:
                result["depthAttempt"]=trial
    else:raise ValueError("Unknown vision stage")
    print(json.dumps(result,allow_nan=False,default=lambda n:n.item()))
