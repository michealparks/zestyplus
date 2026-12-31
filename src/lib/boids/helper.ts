import { Entity } from './entity'
import type { BoidsController } from './controller.js'
import type { BoidsWorkerPlanner } from './worker-planner'
import {
	GUI,
	type FunctionController,
} from 'three/addons/libs/lil-gui.module.min.js'

/**
 * @module ControlHelper
 * A helper class to make examples easier.
 */
export class ControlHelper {
	boidsController: BoidsController
	workerPlanner: BoidsWorkerPlanner

	boidsButton?: FunctionController<ControlHelper, 'addBoids'>
	obstacleButton?: FunctionController<ControlHelper, 'addObstacles'>

	constructor(
		boidsController: BoidsController,
		workerPlanner: BoidsWorkerPlanner
	) {
		this.boidsController = boidsController
		this.workerPlanner = workerPlanner
	}

	addDebugControls() {
		const gui = new GUI()
		gui.add(this.boidsController, 'aligmentWeight', 0, 5).name('Alignment')
		gui.add(this.boidsController, 'cohesionWeight', 0, 5).name('Cohesion')
		gui.add(this.boidsController, 'separationWeight', 0, 5).name('Separation')
		gui.add(this.boidsController, 'maxEntitySpeed', 1, 10).name('Max Speed')

		this.boidsButton = gui.add(this as ControlHelper, 'addBoids')
		this.obstacleButton = gui.add(this as ControlHelper, 'addObstacles')

		this.updateButtonLabels()
	}

	addBoids(count = 50) {
		const boundary = this.boidsController.getBoundary()
		for (let i = 0; i < count; i++) {
			const [x, y, z] = randomInEllipsoid(boundary, 0.8)
			const vx = Math.random() * 4 - 2
			const vy = Math.random() * 4 - 2
			const vz = Math.random() * 4 - 2

			const entity = new Entity(Entity.FLOCK_ENTITY, x, y, z, vx, vy, vz)
			this.boidsController.addFlockEntity(entity)
		}

		if (this.workerPlanner) {
			this.workerPlanner.sendInitialData()
		}

		this.updateButtonLabels()
	}

	addObstacles(obstacleCount = 5) {
		const boundary = this.boidsController.getBoundary()
		for (let i = 0; i < obstacleCount; i++) {
			const [x, y, z] = randomInEllipsoid(boundary, 0.8)

			const entity = new Entity(Entity.OBSTACLE_ENTITY, x, y, z)
			this.boidsController.addObstacleEntity(entity)
		}

		if (this.workerPlanner) {
			this.workerPlanner.sendInitialData()
		}

		this.updateButtonLabels()
	}

	updateButtonLabels() {
		this.boidsButton?.name(
			'Add Boids (' + this.boidsController.getFlockEntities().length + ')'
		)
		this.obstacleButton?.name(
			'Add Obs (' + this.boidsController.getObstacleEntities().length + ')'
		)
	}
}

/**
 * A random point inside the ellipsoid inscribed in the world box, shrunk to
 * `fill` of its radius, so nothing starts out marking the box's corners.
 */
function randomInEllipsoid(
	[bx, by, bz]: [number, number, number],
	fill: number
): [number, number, number] {
	let x: number, y: number, z: number
	do {
		x = Math.random() * 2 - 1
		y = Math.random() * 2 - 1
		z = Math.random() * 2 - 1
	} while (x * x + y * y + z * z > 1)
	return [
		(bx / 2) * (1 + x * fill),
		(by / 2) * (1 + y * fill),
		(bz / 2) * (1 + z * fill),
	]
}
