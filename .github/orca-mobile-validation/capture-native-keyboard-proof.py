"""Drive a real Android keyboard via adb; no fake IME events or metrics."""
import pathlib, re, subprocess, sys, time, xml.etree.ElementTree as ET
variant, destination = sys.argv[1:]
if variant not in {"before", "after"}:
    raise ValueError(variant)
folder = pathlib.Path(destination)
folder.mkdir(parents=True, exist_ok=True)
prefix = ["adb"]
def adb(*args, timeout=20):
    return subprocess.run(prefix + list(args), check=True, capture_output=True, timeout=timeout).stdout
def xml():
    adb("shell", "uiautomator", "dump", "/sdcard/orca-keyboard-proof.xml")
    return adb("shell", "cat", "/sdcard/orca-keyboard-proof.xml")
def texts(document):
    return [v for node in ET.fromstring(document).iter("node") for v in (node.get("text",""),node.get("content-desc","")) if v]
def wait_state(predicate, name, seconds=70):
    deadline=time.monotonic()+seconds
    while time.monotonic()<deadline:
        try:
            document=xml()
            (folder / "latest.xml").write_bytes(document)
            result=predicate(document)
            if result is not None:
                (folder / (name+".xml")).write_bytes(document)
                (folder / (name+".png")).write_bytes(adb("exec-out","screencap","-p"))
                return result
        except (subprocess.SubprocessError,ET.ParseError):
            pass
        time.sleep(1)
    raise RuntimeError(f"Timed out waiting for {name}")
def input_bounds(document):
    for node in ET.fromstring(document).iter("node"):
        if node.get("resource-id","").endswith("fixture-input") or node.get("class")=="android.widget.EditText":
            coords=list(map(int,re.findall(r"-?\d+",node.get("bounds",""))))
            if len(coords)==4 and coords[2]>coords[0] and coords[3]>coords[1]:
                x1,y1,x2,y2=coords
                return (x1+x2)//2,(y1+y2)//2
    return None
def measure(document):
    combined="\n".join(texts(document))
    native=re.search(r"Native keyboard: ([0-9.]+)dp",combined)
    lift=re.search(r"Orca layout lift: ([0-9.]+)dp; keyboard visible: (true|false)",combined)
    return (float(native[1]),float(lift[1]),lift[2]=="true") if native and lift else None
def open_measured(document):
    values=measure(document)
    return values if values and values[0]>20 else None
def closed_measured(document):
    values=measure(document)
    return values if values and values[0]==0 and values[1]==0 and not values[2] else None
def assert_open(values,label):
    native,lift,visible=values
    print(f"{variant} {label}: native={native:g}dp layout={lift:g}dp visible={visible}",flush=True)
    if variant=="before":
        assert lift==0 and not visible, values
    else:
        assert visible and abs(lift-native)<=1, values
try:
    x,y=wait_state(input_bounds,"initial")
    adb("shell","input","tap",str(x),str(y))
    first=wait_state(open_measured,"keyboard-open-first")
    assert_open(first,"first mount")
    # Hide and reopen a real keyboard, which mounts the page anew. A snapshot must recover even if
    # its real show event happened before the page's effect subscribed.
    adb("shell","input","keyevent","4")
    closed=wait_state(closed_measured,"keyboard-hidden")
    print(f"{variant} hidden: {closed}",flush=True)
    x,y=wait_state(input_bounds,"ready-to-reopen")
    adb("shell","input","tap",str(x),str(y))
    reopened=wait_state(open_measured,"keyboard-open-remount")
    assert_open(reopened,"remount")
    print(f"PASS {variant}: real Android IME first mount, hide, remount",flush=True)
finally:
    try:
        (folder/"final.png").write_bytes(adb("exec-out","screencap","-p"))
        (folder/"input-method.txt").write_bytes(adb("shell","dumpsys","input_method"))
        (folder/"logcat.txt").write_bytes(adb("logcat","-d",timeout=35))
    except subprocess.SubprocessError:
        pass
