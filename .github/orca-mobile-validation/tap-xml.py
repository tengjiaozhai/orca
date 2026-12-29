import sys,xml.etree.ElementTree as ET,re
root=ET.parse(sys.argv[1]).getroot(); needle=sys.argv[2].casefold()
for e in root.iter('node'):
    if needle in (e.attrib.get('text','')+' '+e.attrib.get('content-desc','')).casefold():
        nums=[int(n) for n in re.findall(r'\d+',e.attrib['bounds'])]
        if len(nums)==4 and nums[2]>nums[0] and nums[3]>nums[1]:
            print((nums[0]+nums[2])//2,(nums[1]+nums[3])//2);break
else: raise SystemExit('Could not find fixture UI label '+sys.argv[2])
