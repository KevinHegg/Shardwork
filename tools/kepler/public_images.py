"""Build blinded, same-scale three-panel PNGs from consecutive Kepler FFIs.

Supply three time-ordered calibrated Q3 FITS files (first extension is
sufficient), a NASA keplerstellar ra,dec CSV for the whole field, a public
asset directory, and a separate private provenance path. No star is selected
on its observed change. Keep detector positions out of the public directory.
"""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from PIL import Image
from scipy.ndimage import maximum_filter
from scipy.spatial import cKDTree


def read(path):
    with fits.open(path) as hd:
        h = hd[1]
        info = h.fileinfo()
        with open(path, 'rb') as f:
            f.seek(info['hdrLoc'])
            raw = f.read(info['datLoc'] + info['datSpan'] - info['hdrLoc'])
        # Include the original padded header. These products omit DATASUM.
        if not h.header.get('CHECKSUM') or int(np.frombuffer(raw, '>u4').sum()) % 4294967295 != 0:
            raise ValueError('Bad FITS extension checksum')
        if hd[0].header['QUARTER'] != 3 or h.header['CHANNEL'] != 1 or h.header['BUNIT'] != 'electrons/s':
            raise ValueError('Unexpected observation')
        return h.data.astype(float), WCS(h.header), dict(
            extension_sha256=hashlib.sha256(raw).hexdigest(), date=h.header['DATE-OBS'])


def build(paths, catalog, dest, key):
    if key.resolve().is_relative_to(dest.resolve()):
        raise ValueError('Private key must be separate')
    frames, wcs, provenance = zip(*(read(p) for p in paths))
    if len(set(r['date'] for r in provenance)) != 3 or list(provenance) != sorted(provenance,key=lambda r:r['date']):
        raise ValueError('Need three ordered dates')
    positions = np.loadtxt(catalog, delimiter=',', skiprows=1)
    exclude = cKDTree(wcs[0].all_world2pix(positions, 0, quiet=True))
    a = frames[0]
    # Local maxima on the first image only. Skip edge artifacts and blended cores.
    ys, xs = np.where((a == maximum_filter(a, 7)) & (a > 2500) & (a < 80000))
    points = np.array(list(zip(xs, ys)))
    tree = cKDTree(points)
    accepted = []
    ledger = {}
    dest.mkdir(exist_ok=True, parents=True)
    for i in np.random.default_rng(17031).permutation(len(points)):
        x, y = map(int, points[i])
        if not (88 < x < 1070 and 50 < y < 1000) or exclude.query([x,y])[0] < 5:
            continue
        if any(max(abs(x-u), abs(y-v)) < 43 for u,v in accepted):
            continue
        offsets = points - [x, y]
        nearby = points[np.max(np.abs(offsets), axis=1) <= 18]
        if tree.query([x,y], 2)[0][1] < 6 or len(nearby) < 5:
            continue
        # Require at least three reference sources identifiable in every frame.
        refs = [(u,v) for u,v in nearby if (u,v)!=(x,y) and
                all(1300 < z[v-1:v+2,u-1:u+2].max() < 85000 for z in frames)]
        if len(refs)<3:
            continue
        crops = [z[y-21:y+22,x-21:x+22] for z in frames]
        if not np.all(np.isfinite(crops)) or np.min(crops)<-1000 or np.max(crops)>120000:
            continue
        # One fixed mapping across all dates, after local sky subtraction.
        values = np.hstack([c-np.median(c) for c in crops])
        pixels = np.clip(np.rint(16+236*np.arcsinh(values/120)/np.arcsinh(120000/120)),0,255)
        img = Image.fromarray(pixels.astype('uint8')).resize((516,172),Image.Resampling.NEAREST)
        import io
        buffer = io.BytesIO()
        img.save(buffer,format='PNG',optimize=True)
        data = buffer.getvalue()
        sha = hashlib.sha256(data).hexdigest()
        (dest/(sha+'.png')).write_bytes(data)
        accepted.append((x,y))
        label = f'P{100+len(accepted):03d}'
        ledger[label] = dict(x=x, y=y, sha=sha, references=len(refs))
        if len(accepted)==98:
            break
    print(len(ledger), 'different cutouts')
    if len(ledger)!=98 or len(set(r['sha'] for r in ledger.values()))!=98:
        raise ValueError('Insufficient unique images')
    key.write_text(json.dumps(dict(sources=provenance,stars=ledger)))
    key.chmod(0o600)
    (dest/'index.json').write_text(json.dumps({k:v['sha'] for k,v in ledger.items()},indent=2)+'\n')


if __name__=='__main__':
    build(sys.argv[1:4],sys.argv[4],Path(sys.argv[5]),Path(sys.argv[6]))
