import type { MarchingCube } from './MarchingCube'
import type { MarchingPlane } from './MarchingPlane'
import type { Props } from '@threlte/core/webgpu'

export type { PlaneAxis as MarchingPlaneAxis } from './GpuMarchingCubes'
export type MarchingPlaneProps = Props<MarchingPlane>
export type MarchingCubeProps = Props<MarchingCube>
