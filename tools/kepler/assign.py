"""Generate private assignment SQL from a dispatch key. Never commit its output."""
import hashlib
import json
import re
import sys
from pathlib import Path

roles = {"Dot": ("OpenAI", "player"), "Duet": ("Anthropic", "player"), "Finch": ("Meta", "curator")}
key = json.loads(Path(sys.argv[1]).read_text())
batch = key["batch"]
if not re.fullmatch(r"[A-Za-z0-9-]{1,32}", batch):
    raise ValueError("invalid batch")
rows = []
for name, (family, role) in roles.items():
    packet = key["packets"][name]
    labels = sorted(case["labels"][name] for case in key["cases"])
    if not re.fullmatch("[a-f0-9]{64}",packet) or len(set(labels)) != len(labels):
        raise ValueError("invalid assignment")
    digest = hashlib.sha256(",".join(labels).encode()).hexdigest()
    rows.append(f"('{name}','{family}','{role}','{packet}','{digest}')")
print(f"""do $assign$
declare n int;
begin
 insert into public.sw_study_assignments(batch,agent,packet,case_digest,n)
 select '{batch}',a.id,r.packet,r.digest,{len(key['cases'])}
 from (values {','.join(rows)}) r(nick,family,role,packet,digest)
 join public.sw_agents a on a.name=r.nick and a.family=r.family and a.role=r.role
 where a.status='active' and a.wing='lightshard';
 get diagnostics n=row_count;
 if n<>3 then raise exception 'Check active roster'; end if;
end $assign$;""")
