# Spricht alle eingebauten Kategorien mit der Mac-Systemstimme ein (z. B. Siri Stimme 2).
# Aufruf im Projektordner: python3 tools/aufnahmen.py  (vorhandene Dateien bleiben)
import re, subprocess, os, sys, json
src = open('index.html', encoding='utf-8').read()
block = re.search(r'var DATA=\{(.*?)\n  \};', src, re.S).group(1)
cats = re.findall(r"'((?:[^'\\]|\\.)*)'", block)
def slug(s):
    s = s.lower()
    for a,b in (('ä','ae'),('ö','oe'),('ü','ue'),('ß','ss')): s = s.replace(a,b)
    return re.sub(r'[^a-z0-9]+','-',s).strip('-')
items = {slug(c): c for c in cats}
for L in 'ABCDEFGHIJKLMNOPRSTUVWZ':
    items['buchstabe-'+L.lower()] = 'Buchstabe '+L
items['test'] = 'Dinge, die man im Badezimmer findet'
os.makedirs('audio', exist_ok=True)
n=0
for k,t in items.items():
    out=f'audio/{k}.m4a'
    if os.path.exists(out): continue
    subprocess.run(['say','-o','/tmp/_s.aiff',t],check=True)
    subprocess.run(['afconvert','-f','m4af','-d','aac','-b','48000','/tmp/_s.aiff',out],check=True)
    n+=1
os.remove('/tmp/_s.aiff') if os.path.exists('/tmp/_s.aiff') else None
print(len(cats),'Kategorien,',len(items),'Dateien,',n,'neu erzeugt')
