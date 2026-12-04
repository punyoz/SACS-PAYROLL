import sys,re
src,dst,tables=sys.argv[1],sys.argv[2],set(open(sys.argv[3]).read().split())
out=open(dst,'w',encoding='utf-8',newline='\n'); skip=False; skipped=[]; kept=[]
for line in open(src,encoding='utf-8'):
    m=re.match(r'^COPY "(\w+)"\."(\w+)"',line)
    if m:
        t=f'{m[1]}.{m[2]}'
        skip = t not in tables
        (skipped if skip else kept).append(t)
    if not skip: out.write(line)
    elif line.rstrip('\n')=='\.': skip=False
open(sys.argv[4],'w').write(','.join('"%s"."%s"'%tuple(t.split('.')) for t in kept))
print('skipped:',skipped)
