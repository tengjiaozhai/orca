from pathlib import Path
import json, os, subprocess, sys
proof=Path(sys.argv[1])
phase=sys.argv[2]
base="""environmentRecipes:
  - id: dev
    name: Disposable dev environment
    create: ./create.sh
    destroy: ./destroy.sh
    timeoutSeconds: 60
"""
other="""  - id: other
    name: Other environment
    create: ./create.sh
    destroy: ./destroy.sh
    timeoutSeconds: 60s
"""
fixtures={
"valid":base,
"invalid":base.replace("timeoutSeconds: 60","timeoutSeconds: 60s"),
"other-invalid":base+other,
"per-mode-invalid":base.replace("timeoutSeconds: 60","timeoutSeconds: {create: 60, destroy: 10s}"),
"passenv-invalid":base+"    passEnv: CI\n",
"missing-create":base.replace("    create: ./create.sh\n",""),
"duplicate":base+other.replace("id: other","id: dev").replace("timeoutSeconds: 60s","timeoutSeconds: 60"),
}
repo_root=proof/"repos";home=proof/"isolated-home";home.mkdir(exist_ok=True)
env={**os.environ, "HOME":str(home),"XDG_CONFIG_HOME":str(home/".config"),"ORCA_USER_DATA_PATH":str(home/"profile"),"ORCA_BACKGROUND_LAUNCH":"1","TSX_TSCONFIG_PATH":"tsconfig.json"}
def run(name,recipe,json_mode):
 d=repo_root/name;d.mkdir(parents=True,exist_ok=True)
 for script in ("create","destroy"):
  f=d/(script+".sh")
  # This sentinel verifies that the doctor command never runs the recipe.
  f.write_text('#!/bin/sh\nprintf UNEXPECTED_PROVISION > "'+str(d/"unexpected-provision")+'"\nexit 1\n')
  f.chmod(0o700)
 (d/"orca.yaml").write_text(fixtures[name])
 cmd=["node","--import","tsx",".orca-vm-doctor-proof.ts","vm","recipe","doctor",recipe,"--repo-path",str(d)]
 if json_mode:cmd.append("--json")
 r=subprocess.run(cmd,env=env,capture_output=True,text=True,timeout=40)
 assert not (d/"unexpected-provision").exists()
 assert not r.stderr.strip(),r.stderr
 return r.returncode, json.loads(r.stdout) if json_mode else r.stdout
cases=[(n,"dev") for n in fixtures]+[("other-invalid","other")]
expected_warn={
("invalid","dev"):"Steps keep no time limit",
("per-mode-invalid","dev"):"timeoutSeconds.destroy",
("passenv-invalid","dev"):"Scripts only receive basic variables",
("missing-create","dev"):"is missing create",
("duplicate","dev"):"Duplicate recipe id",
("other-invalid","other"):"Steps keep no time limit",
}
report={}
for name,recipe in cases:
 rc,data=run(name,recipe,True)
 expected_fail=name=="missing-create"
 assert rc==(1 if expected_fail else 0),(name,rc,data)
 assert data["ok"] is not expected_fail
 warnings=[c["message"] for c in data["checks"] if c["status"]=="warn"]
 expected=expected_warn.get((name,recipe))
 if phase=="before" or expected is None:
  assert warnings==[],(name,recipe,warnings)
 else:
  assert len(warnings)==1 and expected in warnings[0],(name,recipe,warnings)
 key=name+":"+recipe;report[key]={"exit":rc,"result":data}
 print(phase,key,"exit",rc,"warnings",warnings)
rc,text=run("invalid","dev",False)
assert rc==0
assert ("Steps keep no time limit" in text)==(phase=="after")
(proof/(phase+"-text.txt")).write_text(text)
(proof/(phase+".json")).write_text(json.dumps(report,indent=2))
if phase=="after":
 before=json.loads((proof/"before.json").read_text())
 for key,entry in report.items():
  previous=before[key]
  assert entry["exit"]==previous["exit"]
  current={**entry["result"],"checks":[c for c in entry["result"]["checks"] if not c["id"].startswith("orca_yaml.environment_recipe.")]}
  assert current==previous["result"],key
 print("Verified all pre-existing checks and exit codes unchanged, warning scoped to selected recipe; no recipe scripts ran.")
