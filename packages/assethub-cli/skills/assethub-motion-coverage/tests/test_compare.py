import unittest
from pathlib import Path
from sys import path

path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from compare import compare


def receipt(first, second, *, missing=0):
    return {
        'methodSha256': 'method',
        'requestSha256': 'request',
        'inputSha256': 'asset',
        'frames': [
            {
                'view': 'oblique',
                'frame': frame,
                'regions': {
                    'left_leg': {
                        'bodyInFrontPixels': count,
                        'ownerAbsentPixels': missing if frame == 25 else 0,
                    },
                },
            }
            for frame, count in ((24, first), (25, second))
        ],
    }


class CoverageComparisonTest(unittest.TestCase):
    def test_rejects_a_frame_regression_hidden_by_aggregate_improvement(self):
        result = compare(receipt(8, 0), receipt(3, 2))
        self.assertEqual(result['localizedVerdict'], 'retain_predecessor')
        self.assertEqual(result['individualExposureIncreases'], [
            {'view': 'oblique', 'frame': 25, 'region': 'left_leg', 'visibleBodyRayIncrease': 2},
        ])

    def test_allows_visual_review_after_improvement_without_regression(self):
        result = compare(receipt(8, 0), receipt(3, 0))
        self.assertEqual(result['localizedVerdict'], 'eligible_for_visual_review')
        self.assertEqual({row['group'] for row in result['groups']}, {'left_leg'})
        self.assertFalse(result['handoffAllowed'])

    def test_rejects_new_missing_coverage(self):
        result = compare(receipt(8, 2), receipt(3, 0, missing=1))
        self.assertEqual(result['localizedVerdict'], 'retain_predecessor')
        self.assertEqual(result['individualAbsentIncreases'], [
            {'view': 'oblique', 'frame': 25, 'region': 'left_leg', 'uncoveredRayIncrease': 1},
        ])

    def test_does_not_count_a_ray_changing_category_as_new_exposure(self):
        result = compare(receipt(8, 0, missing=2), receipt(3, 2))
        self.assertEqual(result['localizedVerdict'], 'eligible_for_visual_review')
        self.assertEqual(result['individualExposureIncreases'], [])
