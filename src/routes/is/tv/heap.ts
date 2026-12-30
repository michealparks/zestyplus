export interface Placement {
	/** Middle of the set's underside, with the floor at y = 0. */
	position: [x: number, y: number, z: number]
	quaternion: [x: number, y: number, z: number, w: number]
}

/**
 * Where each set in the heap came to rest. The sets were dropped in layers in
 * a Rapier simulation, using hulls of the model's real mesh, so they rest on
 * each other without overlapping. This is the best of many piles for height
 * and for screens in view. Move one by hand and its neighbours may float.
 */
export const heap: Placement[] = [
	{
		position: [-7.69, 3.33, -5.408],
		quaternion: [-0.0696, -0.0696, 0.7037, 0.7037],
	},
	{
		position: [-1.278, 3.33, -5.955],
		quaternion: [0.0443, 0.0442, 0.7057, 0.7057],
	},
	{ position: [3.665, -0, -5.823], quaternion: [-0, 0.0698, -0, 0.9976] },
	{
		position: [13.465, 3.12, -4.413],
		quaternion: [-0.1331, -0.1643, 0.6158, 0.759],
	},
	{
		position: [-23.764, 3.33, 0.025],
		quaternion: [-0.1242, 0.1242, -0.6961, 0.6961],
	},
	{
		position: [-16.639, 3.341, -0.967],
		quaternion: [0.1039, -0.0995, -0.6994, 0.7001],
	},
	{ position: [-7.682, 4.936, 0.577], quaternion: [0.1929, 0, 0.9812, -0] },
	{
		position: [2.634, 3.33, 1.054],
		quaternion: [-0.1487, -0.1488, 0.6913, 0.6913],
	},
	{
		position: [8.383, 3.33, -0.911],
		quaternion: [0.1114, 0.1114, 0.6983, 0.6983],
	},
	{
		position: [16.081, 3.33, -0.345],
		quaternion: [0.1849, 0.1849, 0.6825, 0.6825],
	},
	{
		position: [18.565, 3.33, 0.783],
		quaternion: [-0.124, 0.124, -0.6962, 0.6962],
	},
	{
		position: [-14.684, 0.265, -7.672],
		quaternion: [-0.2374, 0.6611, 0.2334, 0.6724],
	},
	{
		position: [-9.743, 11.522, -0.936],
		quaternion: [0.2656, -0.073, 0.9597, 0.0561],
	},
	{
		position: [-3.179, 6.658, -2.483],
		quaternion: [0.0314, -0.3781, 0.0094, 0.9252],
	},
	{
		position: [3.145, 5.683, -1.794],
		quaternion: [-0.4068, 0.0438, 0.0195, 0.9123],
	},
	{
		position: [11.092, 6.282, -1.864],
		quaternion: [-0.0453, -0.0329, 0.0155, 0.9983],
	},
	{ position: [16.562, 4.936, -7.664], quaternion: [-0.9891, 0, 0.1473, -0] },
	{
		position: [-8.674, 11.564, -1.856],
		quaternion: [0.0684, -0.2058, -0.0774, 0.9731],
	},
	{
		position: [-2.986, 5.764, -10.522],
		quaternion: [-0.8085, 0.4974, -0.313, -0.0326],
	},
	{
		position: [1.197, 3.33, -18.039],
		quaternion: [-0.6994, -0.6994, -0.104, -0.104],
	},
	{
		position: [10.055, 2.29, -9.805],
		quaternion: [-0.3958, 0.6227, -0.5464, -0.3963],
	},
	{
		position: [-6.766, 16.228, -1.018],
		quaternion: [0.0967, 0.274, -0.0363, 0.9562],
	},
	{
		position: [-6.757, 4.61, -15.138],
		quaternion: [-0.9468, 0.0431, 0.1434, 0.2849],
	},
	{
		position: [-1.09, 2.94, -11.12],
		quaternion: [-0.7049, -0.5252, -0.0552, 0.4735],
	},
	{
		position: [-0.236, 11.488, -1.926],
		quaternion: [-0.3248, 0.5285, -0.0021, 0.7843],
	},
	{ position: [-11.226, -0, 6.522], quaternion: [0, 0.1859, 0, 0.9826] },
	{ position: [9.711, -0, 6.876], quaternion: [0, -0.1012, 0, 0.9949] },
]
