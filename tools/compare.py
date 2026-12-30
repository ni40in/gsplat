"""Make local evaluation sheets from corresponding real and rendered camera views."""
import argparse, json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

def sheet(out,title,headers,rows,subtitle):
    w,h=Image.open(rows[0][1][0]).size
    gap,side,top,pad=14,36,166,63
    canvas=Image.new('RGB',(2*side+len(headers)*(w+gap)-gap,top+len(rows)*(h+pad)+24),'#121617')
    draw=ImageDraw.Draw(canvas)
    font_dir=Path('/System/Library/Fonts/Supplemental/')
    def label(x,y,text,size,bold=False,color='#f4f4ef'):
        face='Arial Bold.ttf' if bold else 'Arial.ttf'
        font=ImageFont.truetype(str(font_dir/face),size)
        draw.text((x,y),text,fill=color,font=font)
    label(side,26,title,38,True)
    label(side,82,subtitle,22,color='#b5c5c6')
    for col,heading in enumerate(headers):
        label(side+(w+gap)*col,133,heading,22,True,color='#9ad8bf')
    for n,(caption,pictures) in enumerate(rows):
        y=top+n*(h+pad)
        for col,path in enumerate(pictures):
            with Image.open(path) as im:
                if im.size!=(w,h):
                    raise ValueError(f'Inconsistent sizes in {path}')
                canvas.paste(im,(side+col*(w+gap),y))
        label(side,y+h+13,caption,22)
    canvas.save(out,quality=95,subsampling=0)
    print(out)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('preview',type=Path)
    parser.add_argument('high',type=Path)
    parser.add_argument('destination',type=Path)
    args=parser.parse_args()
    args.destination.mkdir(parents=True,exist_ok=True)
    jobs=[args.preview,args.high]
    dirs=[Path(json.loads((j/'run.json').read_text())['checks']) for j in jobs]
    quality=[json.loads((d/'quality.json').read_text()) for d in dirs]
    rows=[]
    for name in ['left','midleft','initial','midright','right']:
        a,b=[q['views'][name] for q in quality]
        if a['source_index']!=b['source_index']:
            raise ValueError('Match source indices before comparing')
        caption=f"{a['seconds']:.2f} s     /     Frame {a['source_index']}     /     Luma SSIM     {a['luma_ssim']:.3f} preview     {b['luma_ssim']:.3f} high"
        rows.append((caption,[dirs[0]/(name+'-source.png')]+[d/(name+'-aligned.png') for d in dirs]))
    sheet(args.destination/'comparison.jpg','SplatKing   /   Matched views',['Original 1×','Preview','High'],rows,
          'Five frames used for training. Each column shows the same central crop at the same scale.')
    rows=[(label,[d/(name+'.png') for d in dirs]) for name,label in [
        ('initial','Opening view'),('offset','Camera moved right by 3% of the focus distance'),
        ('above','Camera moved up by 5% of the focus distance')]]
    sheet(args.destination/'movement.jpg','SplatKing   /   Camera movement',['Preview','High'],rows,
          'Each viewer starts at the same video frame. The camera moves without turning.')

if __name__=='__main__':
    main()
