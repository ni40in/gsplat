#!/usr/bin/env python3
"""Audit a short Splat Local job against its original clip, entirely on disk.

Usage: splat-local-main/.venv/bin/python tools/frame_audit.py JOB_DIRECTORY
"""
import argparse
import csv
import json
import subprocess
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image, ImageDraw, ImageFont

cv.setNumThreads(1)


def decode(video, size):
    info = subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_packets',
        '-show_entries', 'packet=pts_time', '-of', 'json', str(video)])
    pts = sorted(float(p['pts_time']) for p in json.loads(info)['packets'])
    width, height = size
    data = subprocess.check_output([
        'ffmpeg', '-v', 'error', '-threads', '2', '-filter_threads', '1',
        '-i', str(video), '-map', '0:v:0', '-vf', f'scale={width}:{height}:flags=area',
        '-fps_mode', 'passthrough', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'])
    images = np.frombuffer(data, np.uint8).reshape((-1, height, width))
    if len(pts) != len(images):
        raise ValueError('This tool expects one video packet with PTS per decoded frame.')
    return images, np.asarray(pts) - pts[0]


def check_continuity(images):
    # Check every source frame, including those omitted by sharp-frames.
    hist = np.array([cv.calcHist([im], [0], None, [32], [0, 256]).ravel()
                     for im in images]) / images[0].size
    tv = np.abs(np.diff(hist, axis=0)).sum(axis=1) / 2
    delta = np.array([cv.absdiff(a, b).mean() for a, b in zip(images, images[1:])])
    lum = np.abs(np.diff(images.mean(axis=(1, 2))))
    candidate = (delta > 40) | ((tv > 0.30) & (delta > 22))
    return dict(possible_cuts_at_index=(np.flatnonzero(candidate) + 1).tolist(),
                luma_jumps_over_15_at_index=(np.flatnonzero(lum > 15) + 1).tolist(),
                max_luma_jump=round(float(max(lum)), 3),
                max_adjacent_mean_absolute_difference=round(float(max(delta)), 3),
                max_adjacent_histogram_tv=round(float(max(tv)), 3))


def contact(files, rows, out):
    ids = np.unique(np.linspace(0, len(rows) - 1, 12).round().astype(int))
    font = ImageFont.load_default(size=15)
    sheet = Image.new('RGB', (4 * 208, 3 * 380), '#17191b')
    draw = ImageDraw.Draw(sheet)
    for k, i in enumerate(ids):
        x, y = 208 * (k % 4) + 8, 380 * (k // 4) + 6
        with Image.open(files[i]) as im:
            im.thumbnail((192, 340), Image.Resampling.LANCZOS)
            sheet.paste(im, (x + (192-im.width)//2, y + (340-im.height)//2))
        r = rows[i]
        draw.text((x, y + 346), f"#{i+1}     source {r['source_index']}    {r['seconds']:.2f} s",
                  fill='white', font=font)
    sheet.save(out, quality=91)


def main(job):
    files = sorted((job/'frames').glob('*.jpg'))
    if not files:
        raise ValueError('No selected JPGs')
    video = Path(json.loads((job/'run.json').read_text())['video']).resolve(strict=True)
    timecodes = video.parent/'frame_timecodes.csv'
    session_time = {}
    if timecodes.is_file():
        with timecodes.open() as f:
            session_time = {int(r['frame_index']): float(r['relative_seconds'])
                            for r in csv.DictReader(f) if r['stream'] == video.stem}

    with Image.open(files[0]) as im:
        dims = im.size
    size = tuple(round(n / max(dims) * 128) for n in dims)
    source, times = decode(video, size)
    thumbs, rows = [], []
    for path in files:
        im = cv.imread(str(path), cv.IMREAD_GRAYSCALE)
        if im is None or im.shape[::-1] != dims:
            raise ValueError(f'Bad or inconsistent dimensions: {path}')
        thumbs.append(cv.resize(im, size, interpolation=cv.INTER_AREA))
        # Standardize to the same resolution for comparing Preview and High.
        scaled = cv.resize(im, tuple(n*6 for n in size), interpolation=cv.INTER_AREA)
        lap = cv.Laplacian(scaled, cv.CV_32F).var()
        rows.append(dict(file=path.name, mean_luma=round(float(im.mean()), 2),
                         luma_at_or_below_3_pct=round(float((im <= 3).mean()*100), 3),
                         luma_at_or_above_252_pct=round(float((im >= 252).mean()*100), 3),
                         laplacian_variance=round(float(lap), 3)))

    distance, indices = cv.batchDistance(np.array(thumbs).reshape(len(files), -1),
                                         source.reshape(len(source), -1), cv.CV_32F,
                                         normType=cv.NORM_L2, K=2)
    rms = distance / np.sqrt(source[0].size)
    best = indices[:, 0]
    for r, idx, (d1, d2) in zip(rows, best, rms):
        r.update(source_index=int(idx), seconds=round(float(times[idx]), 6),
                 session_seconds=session_time.get(int(idx)),
                 match_rmse=round(float(d1), 3), runner_up_rmse=round(float(d2), 3))

    def values(key):
        return np.array([r[key] for r in rows])

    def stats(x):
        return np.percentile(x, [0, 50, 100]).round(3).tolist()

    def flagged(mask):
        return [r['file'] for r, bad in zip(rows, mask) if bad]

    gaps = np.diff(times[best])
    detail = values('laplacian_variance')
    local_median = [np.median(detail[max(0, i-4):i+5]) for i in range(len(rows))]
    summary = dict(selected=len(files), size_px=dims, source_frames=len(times),
                   source_index_first_last=[int(best[0]), int(best[-1])],
                   selected_seconds_first_last=times[best[[0, -1]]].round(5).tolist(),
                   selected_span_pct=round(float(np.ptp(times[best])/np.ptp(times)*100), 2),
                   nonincreasing_after=flagged(np.diff(best) <= 0),
                   gap_seconds_min_median_max=stats(gaps),
                   gaps_over_half_second_after=flagged(gaps > .5001),
                   match_rmse_min_median_max=stats(rms[:, 0]),
                   ambiguous_or_poor_matches=flagged((rms[:, 0] > 6) | (rms[:, 1] < 1.15*rms[:, 0])),
                   mean_luma_min_median_max=stats(values('mean_luma')),
                   dark_pct_min_median_max=stats(values('luma_at_or_below_3_pct')),
                   bright_pct_min_median_max=stats(values('luma_at_or_above_252_pct')),
                   laplacian_variance_min_median_max=stats(detail),
                   possible_blur=flagged(detail < .45*np.array(local_median)),
                   **check_continuity(source))
    report = dict(video=str(video), summary=summary, notes=[
        'Zero-based source indices are independent nearest matches by grayscale thumbnail RMSE, in presentation order.',
        'Seconds are video PTS from the first packet. Session seconds use the original SplatKing CSV.',
        'All brightness values use 8-bit luma. Dark and bright are <=3 and >=252.',
        'Possible blur means Laplacian variance below 45% of a 9-selection local median at 768px. Detail affects this proxy.',
        'Possible cuts are adjacent source mean absolute differences above 40, or above 22 with histogram TV above 0.30.',
        'These are screening heuristics. Neither short-interval coverage nor visual quality is guaranteed.'
    ], selected=rows)
    contact(files, rows, job/'contact-sheet.jpg')
    (job/'frame-audit.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(summary, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('job', type=Path)
    main(parser.parse_args().job)
