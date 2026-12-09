from pathlib import Path
from random import Random
import json
import struct
import zlib

ROOT = Path(__file__).resolve().parents[1]
TILE = 16
PALETTE = {
    'grass': '#537851', 'grassDark': '#466c48', 'path': '#ba9b69',
    'plaza': '#b9b494', 'water': '#427c8f', 'shore': '#567f76',
    'forest': '#23524b', 'tree': '#31694d', 'trunk': '#684838',
    'roof': '#875051', 'brick': '#b97961', 'wood': '#a67851',
    'stone': '#657570', 'grey': '#a7a99c', 'wall': '#746263',
    'floor': '#ad8c6c', 'rug': '#727a91', 'light': '#ebc779',
    'bridge': '#886044', 'deep': '#293747', 'cream': '#efd4a5',
}
NAMES = ['grass','longGrass','path','plaza','water','shore','treeTop','treeTrunk',
         'bush','flowers','rock','fence','bridge','roof','roofEdge','brick',
         'door','window','floor','wall','rug','bed','table','chair',
         'shelf','counter','box','lamp','sign','flowersBlue','tools','glow']
ID = {name: i+1 for i,name in enumerate(NAMES)}


def color(key):
    s = PALETTE.get(key,key).lstrip('#')
    return tuple(bytes.fromhex(s)) + (255,)


def tile(name, i):
    rng = Random(i+71)
    p = [(0,0,0,0)] * 256
    def rect(x,y,w,h,c):
        for j in range(max(0,y),min(16,y+h)):
            for k in range(max(0,x),min(16,x+w)):
                p[j*16+k] = color(c)
    def dots(c,n):
        for _ in range(n):
            rect(rng.randrange(16),rng.randrange(16),rng.choice((1,1,2)),1,c)
    if name in {'grass','longGrass','path','plaza','water','shore','bridge','roof','roofEdge','brick','floor','wall','rug'}:
        base = {'longGrass':'grassDark','roofEdge':'roof'}.get(name,name)
        rect(0,0,16,16,base)
        if name in ('grass','longGrass'):
            dots('#62885a',16)
            if name=='longGrass':
                for x,y in [(2,8),(9,4),(12,13),(5,15)]:
                    rect(x,y-2,1,3,'#7b9863')
                    rect(x+1,y,2,1,'#3c6546')
        elif name in ('path','plaza','floor','rug'):
            dots({'path':'#d8b989','plaza':'#ded1a5','floor':'#c5a17b','rug':'#9998a7'}[name],18)
            if name!='path':
                for y in (0,8): rect(0,y,16,1,{'floor':'#8f6e53','rug':'#575f76','plaza':'#8c8876'}[name])
                rect(3,0,1,8,{'floor':'#8f6e53','rug':'#575f76','plaza':'#8c8876'}[name])
                rect(11,8,1,8,{'floor':'#8f6e53','rug':'#575f76','plaza':'#8c8876'}[name])
        elif name in ('water','shore'):
            rect(1,4,5,1,'#639db0'); rect(9,10,4,1,'#75acb4'); rect(3,13,5,1,'#376d83')
        elif name in ('roof','roofEdge'):
            for y in range(0,16,4):
                rect(0,y,16,1,'#b27669'); rect((y*3)%16,y+1,1,3,'#653f49')
            if name=='roofEdge': rect(0,13,16,3,'#533e45')
        else:
            shade={'brick':'#8b5753','wall':'#514851','bridge':'#563e36'}[name]
            for y in (0,7,14):
                rect(0,y,16,1,shade); rect((y*5)%12+1,y,1,7,shade)
    if name=='treeTop':
        for x,y,w,h,c in [(2,5,12,10,'forest'),(0,8,16,5,'forest'),(4,1,8,12,'tree'),(2,4,11,7,'tree'),(4,4,5,2,'#578454'),(7,2,3,1,'#72a068'),(9,9,4,2,'#427b53')]: rect(x,y,w,h,c)
    elif name=='treeTrunk':
        rect(2,0,12,6,'forest'); rect(0,0,15,3,'tree'); rect(6,4,5,10,'trunk'); rect(7,5,1,7,'#a67550'); rect(4,13,8,2,'#365a48')
    elif name=='bush':
        rect(2,7,12,7,'forest'); rect(4,4,8,8,'tree'); rect(3,7,10,3,'#689362'); rect(6,5,3,2,'#8eb079')
    elif name.startswith('flowers'):
        for x,y in [(3,4),(9,9),(12,5)]:
            rect(x,y,1,5,'forest');rect(x-1,y,3,2,'#b7d1dc' if name.endswith('Blue') else '#f2bd83');rect(x,y-1,1,1,'#f3e4be')
    elif name=='rock':
        rect(2,7,12,8,'stone');rect(4,4,8,7,'grey');rect(5,5,4,2,'#c9c6a9');rect(4,13,10,2,'#495c5c')
    elif name=='fence':
        rect(0,6,16,3,'wood');rect(1,3,3,12,'trunk');rect(12,3,3,12,'trunk');rect(1,3,3,2,'light');rect(12,3,3,2,'light')
    elif name in ('door','window'):
        rect(2,1,12,15,'deep');rect(4,3,8,13 if name=='door' else 9,'wood' if name=='door' else '#8bb1ad')
        rect(9,8,2,2,'light')
        if name=='window': rect(7,3,1,9,'deep');rect(4,7,8,1,'deep')
    elif name=='lamp':
        rect(7,5,2,10,'deep');rect(4,1,8,6,'deep');rect(5,2,6,4,'light');rect(2,14,12,1,'stone')
    elif name=='sign':
        rect(7,5,2,10,'trunk');rect(1,3,14,8,'trunk');rect(2,3,12,5,'wood');rect(4,5,8,1,'cream')
    elif name in ('bed','table','chair','shelf','counter','box','tools'):
        w={'chair':9,'tools':14}.get(name,14)
        rect(1,3,w,12,'trunk');rect(2,3,w-2,8,'wood')
        if name=='bed': rect(3,4,11,3,'cream');rect(3,8,11,5,'rug')
        if name=='shelf': rect(3,5,10,1,'light');rect(3,8,10,1,'light')
        if name in ('tools','counter'): rect(4,4,3,4,'grey');rect(9,6,3,3,'light')
        if name=='box': rect(7,3,2,11,'trunk')
    elif name=='glow':
        rect(6,4,4,8,'light');rect(4,6,8,4,'light')
    return p


def atlas():
    side = 18
    w,h=8*side,4*side
    pixels=bytearray(w*h*4)
    for index,name in enumerate(NAMES):
        source=tile(name,index)
        ox,oy=index%8*side,index//8*side
        for y in range(side):
            for x in range(side):
                a=(max(0,min(y-1,15))*16+max(0,min(x-1,15)))
                k=((oy+y)*w+ox+x)*4
                pixels[k:k+4]=bytes(source[a])
    def chunk(kind,data):
        return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data))
    rows=b''.join(b'\0'+pixels[i:i+w*4] for i in range(0,len(pixels),w*4))
    target=ROOT/'apps/web/public/art/world-atlas.png'
    target.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,6,0,0,0))+
                       chunk(b'IDAT',zlib.compress(rows,9))+chunk(b'IEND',b''))


def prop(name, value):
    return {'name':name,'type':'int' if type(value) is int else 'string','value':value}


class Map:
    def __init__(self,key,label,w,h,kind):
        self.key,self.label,self.w,self.h,self.kind=key,label,w,h,kind
        self.tiles={name:[ID['floor' if kind=='interior' else 'grass'] if name=='Ground' else 0]*(w*h)
                    for name in ('Ground','GroundDetails','DecorationBelow','Collision','Overhead')}
        self.groups={name:[] for name in ('Objects','Portals','Spawns','Interactions','Lights','AmbientEffects','EncounterZones')}
        self.count=0
    def fill(self,layer,x,y,w,h,kind):
        n=ID[kind] if kind else 0
        for v in range(y,y+h):
            for u in range(x,x+w):
                if 0<=u<self.w and 0<=v<self.h: self.tiles[layer][v*self.w+u]=n
    def object(self,group,name,x,y,w=0,h=0,properties=None):
        self.count+=1
        self.groups[group].append(dict(id=self.count,name=name,type=group,x=16*x+(0 if w else 8),
          y=16*y+(0 if h else 8),width=16*w,height=16*h,point=not bool(w),rotation=0,visible=True,
          properties=[prop(k,v) for k,v in (properties or {}).items()]))
    def spawn(self,name,x,y,facing='south'):
        self.object('Spawns',name,x,y,properties={'facing':facing})
    def portal(self,name,x,y,dest,spawn):
        self.object('Portals',name,x,y,1,1,{'target':dest,'spawn':spawn,'transition':'fade'})
    def item(self,kind,x,y,solid=True):
        self.object('Objects',f'{kind.lower()}-{x}-{y}',x,y,properties={'tile':ID[kind]})
        if solid: self.fill('Collision',x,y,1,1,kind)
    def tree(self,x,y):
        self.item('treeTrunk',x,y)
        self.fill('Overhead',x,y-1,1,1,'treeTop')
    def sign(self,name,label,x,y):
        self.item('sign',x,y)
        self.object('Interactions',name,x,y,properties={'text':label})
    def lamp(self,x,y):
        self.item('lamp',x,y)
        self.object('Lights',f'lamp-{x}-{y}',x,y,properties={'radius':34})
    def border(self):
        for x in range(self.w):
            for y in (0,self.h-1):
                self.fill('Collision',x,y,1,1,'rock')
        for y in range(1,self.h-1):
            for x in (0,self.w-1):
                self.fill('Collision',x,y,1,1,'rock')
        if self.kind=='interior':
            self.fill('GroundDetails',0,0,self.w,1,'wall')
            self.fill('GroundDetails',0,self.h-1,self.w,1,'wall')
            self.fill('GroundDetails',0,1,1,self.h-2,'wall')
            self.fill('GroundDetails',self.w-1,1,1,self.h-2,'wall')
    def scatter(self,seed,boxes):
        rng=Random(seed)
        for a,b,c,d in boxes:
            for y in range(b,d):
                for x in range(a,c):
                    if rng.random()<0.14:
                        self.fill('DecorationBelow',x,y,1,1,rng.choice(['longGrass','flowers','flowersBlue']))
                    if rng.random()<0.035 and self.tiles['Collision'][y*self.w+x]==0: self.tree(x,y)
    def save(self):
        layers=[]
        for name,data in self.tiles.items():
            layers.append(dict(name=name,type='tilelayer',data=data,width=self.w,height=self.h,opacity=1,visible=name!='Collision',x=0,y=0))
        for name,objects in self.groups.items():
            layers.append(dict(name=name,type='objectgroup',objects=objects,draworder='topdown',opacity=1,visible=name=='Objects',x=0,y=0))
        for i,layer in enumerate(layers,1): layer['id']=i
        doc=dict(type='map',version='1.10',tiledversion='1.12.2',orientation='orthogonal',renderorder='right-down',
          infinite=False,width=self.w,height=self.h,tilewidth=16,tileheight=16,layers=layers,nextlayerid=len(layers)+1,
          nextobjectid=self.count+1,properties=[prop('mapId',self.key),prop('mapVersion',1),prop('label',self.label),prop('profile',self.kind)],
          tilesets=[dict(firstgid=1,name='tecmon-d02-v1',tilewidth=16,tileheight=16,tilecount=32,columns=8,
             margin=1,spacing=2,image='../../apps/web/public/art/world-atlas.png',imagewidth=144,imageheight=72)])
        (ROOT/'game-data/maps'/f'{self.key}.json').write_text(json.dumps(doc,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf-8')


town_id='eldoria-starter-town'
city=Map(town_id,'Vila de Alvorada',64,48,'exterior')
city.border()
city.fill('Ground',7,23,50,3,'path')
city.fill('Ground',28,18,9,11,'plaza')
city.fill('Ground',30,26,5,18,'path')
city.scatter(41,[(3,3,24,21),(40,3,60,21),(4,28,27,45),(38,28,60,45)])
for x,y in [(23,22),(41,22),(27,26),(37,26),(30,18),(34,18),(28,30),(36,30)]: city.lamp(x,y)
for x in (28,32,36):
    city.fill('Collision',x-1,15,3,4,'brick')
    city.fill('GroundDetails',x-1,15,3,4,'brick')
    city.fill('Overhead',x-1,14,3,3,'roof')
    city.fill('Overhead',x-1,16,3,1,'roofEdge')
    city.item('window',x-1,17,False);city.item('window',x+1,17,False)
    city.item('door',x,18,False)
    city.fill('Collision',x,18,1,1,None)
for x in (8,12,16,46,50,54): city.item('fence',x,28)
city.spawn('start',32,24)
city.sign('plaza','Praça de Alvorada. Há duas rotas e três portas na vila.',33,23)
city.sign('trail-west','Trilha do Vale. A ponte atravessa o rio.',22,23)
city.sign('trail-east','Trilha das Lanternas. A mata termina no mirante.',42,23)
city.portal('west',22,24,'eldoria-route-01','entry')
city.portal('east',42,24,'eldoria-route-02','entry')
city.spawn('west-back',23,24,'east');city.spawn('east-back',41,24,'west')
for x,label,name in [(28,'Casa inicial','starter-home'),(32,'Centro de recuperação','recovery-center'),(36,'Oficina','workshop')]:
    city.portal(name,x,18,name,'entry')
    city.spawn(name+'-back',x,19)
    city.object('Interactions',name+'-sign',x,18,properties={'text':label})
city.object('AmbientEffects','vila-folhas',25,27,properties={'effect':'leaf'})
city.save()

route=Map('eldoria-route-01','Rota 01 · Trilha do Vale',80,48,'exterior')
route.border()
route.scatter(136,[(3,4,76,20),(3,28,76,44)])
route.fill('Ground',4,23,73,3,'path')
route.fill('Ground',34,1,12,46,'shore')
route.fill('Ground',35,1,10,46,'water')
route.fill('Collision',34,1,12,46,None)
route.fill('Collision',35,1,10,46,'water')
for layer in ('DecorationBelow','Overhead'):
    route.fill(layer,34,1,12,46,None)
route.groups['Objects']=[o for o in route.groups['Objects'] if not 34<=o['x']/16<46]
route.fill('Ground',34,23,12,3,'bridge')
route.fill('Collision',34,23,12,3,None)
route.portal('back',6,24,town_id,'west-back');route.spawn('entry',7,24,'east')
route.sign('river','Ponte do Vale. A água ao redor não é atravessável.',32,22)
for x,y in [(31,25),(48,22),(67,26),(12,22)]: route.item('rock',x,y)
route.object('AmbientEffects','rio',39,20,properties={'effect':'water'})
route.object('AmbientEffects','rio-sul',39,28,properties={'effect':'water'})
route.object('AmbientEffects','folhas',18,20,properties={'effect':'leaf'})
route.save()

route=Map('eldoria-route-02','Rota 02 · Trilha das Lanternas',64,64,'exterior')
route.border()
route.scatter(246,[(3,5,58,25),(3,36,58,60)])
route.fill('Ground',4,30,53,3,'path');route.fill('Ground',42,30,8,22,'path')
route.fill('Collision',42,30,8,22,None)
route.fill('Overhead',42,34,8,18,None)
route.groups['Objects']=[o for o in route.groups['Objects'] if not (42<=o['x']/16<50 and 35<=o['y']/16<52)]
route.portal('back',6,31,town_id,'east-back');route.spawn('entry',7,31,'east')
for x,y in [(12,29),(23,33),(37,29),(48,33),(47,42),(45,53)]: route.lamp(x,y)
route.sign('mirante','Mirante das Lanternas. A passagem adiante permanece fechada.',54,30)
for x in range(50,57): route.item('fence',x,35)
route.object('AmbientEffects','luciole',26,30,properties={'effect':'night'})
route.object('AmbientEffects','folhas',17,31,properties={'effect':'leaf'})
route.save()

for key,label,w,h,decor in [
  ('starter-home','Casa inicial',20,16,[(3,4,'bed'),(4,4,'bed'),(7,4,'shelf'),(8,4,'shelf'),(9,6,'table'),(8,6,'chair'),(11,6,'chair')]),
  ('recovery-center','Centro de recuperação',24,18,[(8,5,'counter'),(9,5,'counter'),(10,5,'counter'),(11,5,'counter'),(13,5,'counter'),(18,5,'tools'),(4,7,'chair'),(5,7,'chair'),(6,7,'chair')]),
  ('workshop','Oficina',24,18,[(4,5,'table'),(5,5,'tools'),(7,5,'table'),(9,5,'shelf'),(10,5,'shelf'),(11,5,'shelf'),(18,7,'box'),(19,7,'box'),(17,5,'tools')]),
]:
    room=Map(key,label,w,h,'interior')
    room.border()
    room.fill('Ground',w//2-3,8,7,h-9,'rug')
    for x,y,t in decor: room.item(t,x,y)
    for x in (4,w-5):
        room.item('window',x,1,False)
        room.lamp(x,4)
    room.item('door',w//2,h-1,False)
    room.portal('exit',w//2,h-2,town_id,key+'-back')
    room.spawn('entry',w//2,h-3,'north')
    room.sign('interior',label+' · Ambiente de exploração.',w//2+2,h-4)
    room.save()
atlas()
