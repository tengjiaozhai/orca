import pathlib,random,subprocess,sys,zlib
repo=pathlib.Path(sys.argv[1])
repo.mkdir()
def git(*args):
    subprocess.run(['git','-C',str(repo),*args],check=True)
def pdf(seed):
    # Valid single-page scan-like grayscale image. Actual image stream and xref.
    data=zlib.compress(random.Random(seed).randbytes(2100000))
    draw=b'q 600 0 0 700 0 0 cm /Im0 Do Q\n'
    objs=[b'<< /Type /Catalog /Pages 2 0 R >>',b'<< /Type /Pages /Count 1 /Kids [3 0 R] >>',b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 700] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>',f'<< /Type /XObject /Subtype /Image /Width 1400 /Height 1500 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length {len(data)} >>\nstream\n'.encode()+data+b'\nendstream',f'<< /Length {len(draw)} >>\nstream\n'.encode()+draw+b'endstream']
    out=b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'; offsets=[]
    for i,o in enumerate(objs,1):
        offsets.append(len(out));out+=f'{i} 0 obj\n'.encode()+o+b'\nendobj\n'
    xref=len(out);out+=f'xref\n0 {len(objs)+1}\n0000000000 65535 f \n'.encode()
    for off in offsets: out+=f'{off:010} 00000 n \n'.encode()
    return out+f'trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
git('init','-b','main');git('config','user.name','PDF Proof');git('config','user.email','proof@example.invalid');git('lfs','install','--local');git('lfs','track','*.pdf')
for seed in [1,2]:
    raw=pdf(seed);(repo/'report.pdf').write_bytes(raw);print('Actual PDF bytes:',len(raw));git('add','.')
    if seed==1:git('commit','-m','Initial scan')
git('lfs','ls-files')
