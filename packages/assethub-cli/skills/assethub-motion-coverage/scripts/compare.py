"""Compare coverage receipts using identical ray grids, regions, and sample keys."""
import argparse
import json
from pathlib import Path
from collections import defaultdict


def frame_map(report):
    rows = {(frame['view'], frame['frame']): frame['regions'] for frame in report['frames']}
    if len(rows) != len(report['frames']) or not rows:
        raise ValueError('Empty or duplicate view/frame keys')
    return rows


def compare(baseline, candidate):
    for key in ('methodSha256', 'requestSha256'):
        if baseline[key] != candidate[key]:
            raise ValueError(f'Incompatible coverage measurement: {key}')
    before, after = map(frame_map, (baseline, candidate))
    if before.keys() != after.keys():
        raise ValueError('Sample keys changed')
    summary = defaultdict(lambda: {'before': [0, 0], 'after': [0, 0]})
    absent_increases = []
    exposure_increases = []
    for (view, frame), regions in before.items():
        proposed = after[view, frame]
        if regions.keys() != proposed.keys():
            raise ValueError('Region roster changed')
        for region, original in regions.items():
            current = proposed[region]
            for partition in ('all', 'holdout_even') if frame % 2 == 0 else ('all',):
                entry = summary[(view, region, partition)]
                for name, evidence in [('before', original), ('after', current)]:
                    entry[name][0] += evidence['bodyInFrontPixels']
                    entry[name][1] += evidence['ownerAbsentPixels']
            location = {'view': view, 'frame': frame, 'region': region}
            absent_delta = current['ownerAbsentPixels'] - original['ownerAbsentPixels']
            if absent_delta > 0:
                absent_increases.append({**location, 'uncoveredRayIncrease': absent_delta})
            exposure_delta = (
                current['bodyInFrontPixels'] + current['ownerAbsentPixels']
                - original['bodyInFrontPixels'] - original['ownerAbsentPixels']
            )
            if exposure_delta > 0:
                exposure_increases.append({**location, 'visibleBodyRayIncrease': exposure_delta})
    holdout_frames = [entry for (_, _, split), entry in summary.items() if split == 'holdout_even']
    improves = any(sum(entry['after']) < sum(entry['before']) for entry in holdout_frames)
    verdict = (
        'eligible_for_visual_review'
        if improves and not absent_increases and not exposure_increases
        else 'retain_predecessor'
    )
    return {'localizedVerdict': verdict, 'handoffAllowed': False,
            'columns':['bodyInFrontPixels','ownerAbsentPixels'],
            'groups': [{'view':v,'group':g,'split':s,**counts} for (v,g,s),counts in sorted(summary.items())],
            'individualAbsentIncreases':absent_increases,
            'individualExposureIncreases':exposure_increases,
            'baselineSha256':baseline['inputSha256'],'candidateSha256':candidate['inputSha256'],
            'methodSha256':baseline['methodSha256'],'requestSha256':baseline['requestSha256']}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ('before','after','output'):
        cli.add_argument(name,type=Path)
    args=cli.parse_args()
    result=compare(json.loads(args.before.read_text()),json.loads(args.after.read_text()))
    args.output.write_text(json.dumps(result,indent=2)+'\n')


if __name__=='__main__':
    main()
