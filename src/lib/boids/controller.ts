import { Entity } from './entity'
import { Grid } from './grid'

/**
 * @module BoidsController
 * BoidsController class defines a container for boids entities.
 * All entities (flock or obstalces) are added to BoidsController.
 * BoidsController calculates and updates entity positions and velocities.
 */
export class BoidsController {
	grid: Grid
	subDivisionCount: number
	flockEntities: Entity[] = []
	obstacleEntities: Entity[] = []

	boundaryX: number
	boundaryY: number
	boundaryZ: number

	aligmentWeight = 2.0
	cohesionWeight = 4
	separationWeight = 0.3

	maxEntitySpeed = 5

	aligmentRadius = 100
	cohesionRadius = 100
	separationRadius = 100
	obstacleRadius = 100

	/** How strongly pulling obstacles draw flock entities toward them. */
	attractWeight = 0
	/** Flock entities farther than this from an obstacle feel no pull. */
	attractRadius = 400
	/**
	 * Inside this distance the pull fades out, so entities orbit an obstacle
	 * instead of diving into it.
	 */
	attractCoreRadius = 120
	/** Per-obstacle pull strength [0..1], indexed like `obstacleEntities`. */
	obstaclePulls: Float32Array = new Float32Array()

	/**
	 * How hard flock entities steer back toward the middle of the world.
	 * The world edge is a soft ellipsoid inside the box, not its walls, so
	 * flocks curve away in wide arcs and never pile up along a flat face.
	 */
	boundaryWeight = 4
	/**
	 * Fraction of the ellipsoid's radius at which the turn-back starts: inside
	 * it entities fly free, beyond it the pull grows with the square.
	 */
	boundaryInner = 0.55

	/**
	 * Constructor for the BoidsController
	 * @param boundaryX world size in x axis
	 * @param boundaryY world size in y axis
	 * @param boundaryZ world size in z axis
	 * @param subDivisionCount subdivision count defines the grid size.
	 * If it is given 10, world will be splitted into 10*10*10 cubes for spatial partitioning.
	 */
	constructor(
		boundaryX = 500,
		boundaryY = 500,
		boundaryZ = 500,
		subDivisionCount = 1
	) {
		const maxSize = Math.max(boundaryX, boundaryY, boundaryZ)
		this.grid = new Grid(maxSize, maxSize / subDivisionCount)
		this.subDivisionCount = subDivisionCount
		this.boundaryX = boundaryX
		this.boundaryY = boundaryY
		this.boundaryZ = boundaryZ
	}

	/**
	 * Adds flock entity to boids container
	 */
	addFlockEntity(entity: Entity) {
		this.grid.addEntity(entity)
		this.flockEntities.push(entity)
	}

	/**
	 * Returns flock entities
	 */
	getFlockEntities() {
		return this.flockEntities
	}

	/**
	 * Adds obstacle entity to boids controller
	 */
	addObstacleEntity(entity: Entity) {
		this.grid.addEntity(entity)
		this.obstacleEntities.push(entity)
	}

	/**
	 * Returns obstacle entities
	 */
	getObstacleEntities() {
		return this.obstacleEntities
	}

	/**
	 * Returns world boundary
	 */
	getBoundary(): [number, number, number] {
		return [this.boundaryX, this.boundaryY, this.boundaryZ]
	}

	/**
	 * Sets max speed for flock entities.
	 */
	setMaxSpeed(s: number) {
		this.maxEntitySpeed = s
	}

	/**
	 * Sets aligment weight. This changes how much flock entities are effected by each others alignment
	 */
	setAligmentWeight(w: number) {
		this.aligmentWeight = w
	}

	/**
	 * Sets cohesion weight. This changes how much flock entities are inclined to stick together
	 */
	setCohesionWeight(w: number) {
		this.cohesionWeight = w
	}

	/**
	 * Sets separation weight. This changes how much flock entities are inclined to separate from each together
	 */
	setSeparationWeight(w: number) {
		this.separationWeight = w
	}

	/**
	 * Sets world boundary
	 */
	setBoundary(x: number, y: number, z: number) {
		this.boundaryX = x
		this.boundaryY = y
		this.boundaryZ = z
	}

	/**
	 * iterate calculates the new position for flock entities.
	 * start and end indices are used for parallelization of this calculation
	 * @param start start index for calculation
	 * @param  end end index for calculation
	 */
	iterate(start = 0, end = this.flockEntities.length) {
		for (let i = start; i < end; i++) {
			const entity = this.flockEntities[i]
			const aligmentVel = this.computeAlignment(entity)
			const cohVel = this.computeCohesion(entity)
			const sepVel = this.computeSeparation(entity)
			const obsVel = this.computeObstacles(entity)
			const attVel = this.computeAttraction(entity)
			const homeVel = this.computeBoundary(entity)

			// add components
			const vx =
				this.aligmentWeight * aligmentVel[0] +
				this.cohesionWeight * cohVel[0] +
				50 * this.separationWeight * sepVel[0] +
				100 * obsVel[0] +
				this.attractWeight * attVel[0] +
				this.boundaryWeight * homeVel[0]
			const vy =
				this.aligmentWeight * aligmentVel[1] +
				this.cohesionWeight * cohVel[1] +
				50 * this.separationWeight * sepVel[1] +
				100 * obsVel[1] +
				this.attractWeight * attVel[1] +
				this.boundaryWeight * homeVel[1]
			const vz =
				this.aligmentWeight * aligmentVel[2] +
				this.cohesionWeight * cohVel[2] +
				50 * this.separationWeight * sepVel[2] +
				100 * obsVel[2] +
				this.attractWeight * attVel[2] +
				this.boundaryWeight * homeVel[2]

			entity.addVelocity(vx, vy, vz)
			entity.move(
				this.maxEntitySpeed,
				this.boundaryX,
				this.boundaryY,
				this.boundaryZ
			)
		}
	}

	/**
	 * Computes alignment vector for the given entity
	 * @returns alignment vector
	 */
	computeAlignment(entity: Entity): [number, number, number] {
		let aligmentX = 0
		let aligmentY = 0
		let aligmentZ = 0
		let neighborCount = 0

		this.grid.getEntitiesInCube(
			entity.x,
			entity.y,
			entity.z,
			this.aligmentRadius,
			(currentEntity) => {
				if (
					currentEntity != entity &&
					currentEntity.getType() == Entity.FLOCK_ENTITY &&
					entity.getDistance(currentEntity) < this.aligmentRadius
				) {
					neighborCount++
					aligmentX += currentEntity.vx
					aligmentY += currentEntity.vy
					aligmentZ += currentEntity.vz
				}
			}
		)

		if (neighborCount > 0) {
			aligmentX /= neighborCount
			aligmentY /= neighborCount
			aligmentZ /= neighborCount
			const aligmentMag = Math.sqrt(
				aligmentX * aligmentX + aligmentY * aligmentY + aligmentZ * aligmentZ
			)
			if (aligmentMag > 0) {
				aligmentX /= aligmentMag
				aligmentY /= aligmentMag
				aligmentZ /= aligmentMag
			}
		}

		return [aligmentX, aligmentY, aligmentZ]
	}

	/**
	 * Computes cohesion vector for the given entity
	 * @returns cohesion vector
	 */
	computeCohesion(entity: Entity): [number, number, number] {
		let cohX = 0
		let cohY = 0
		let cohZ = 0
		let neighborCount = 0

		this.grid.getEntitiesInCube(
			entity.x,
			entity.y,
			entity.z,
			this.cohesionRadius,
			(currentEntity) => {
				if (
					currentEntity != entity &&
					currentEntity.getType() == Entity.FLOCK_ENTITY &&
					entity.getDistance(currentEntity) < this.cohesionRadius
				) {
					neighborCount++
					cohX += currentEntity.x
					cohY += currentEntity.y
					cohZ += currentEntity.z
				}
			}
		)

		if (neighborCount > 0) {
			cohX /= neighborCount
			cohY /= neighborCount
			cohZ /= neighborCount

			cohX = cohX - entity.x
			cohY = cohY - entity.y
			cohZ = cohZ - entity.z

			const cohMag = Math.sqrt(cohX * cohX + cohY * cohY + cohZ * cohZ)
			if (cohMag > 0) {
				cohX /= cohMag
				cohY /= cohMag
				cohZ /= cohMag
			}
		}

		return [cohX, cohY, cohZ]
	}

	/**
	 * Computes separation vector for the given entity
	 * @param {Entity} entity
	 * @returns {Array} separation vector
	 */
	computeSeparation(entity: Entity) {
		let sepX = 0
		let sepY = 0
		let sepZ = 0

		this.grid.getEntitiesInCube(
			entity.x,
			entity.y,
			entity.z,
			this.separationRadius,
			(currentEntity) => {
				let distance = entity.getDistance(currentEntity)
				if (distance <= 0) {
					distance = 0.01
				}

				if (
					currentEntity != entity &&
					currentEntity.getType() == Entity.FLOCK_ENTITY &&
					distance < this.separationRadius
				) {
					const sx = entity.x - currentEntity.x
					const sy = entity.y - currentEntity.y
					const sz = entity.z - currentEntity.z
					sepX += sx / distance / distance
					sepY += sy / distance / distance
					sepZ += sz / distance / distance
				}
			}
		)

		return [sepX, sepY, sepZ]
	}

	/**
	 * Computes the pull toward obstacles with a pull strength set in
	 * `obstaclePulls`. Each pull is a unit direction scaled by its strength,
	 * fading in from `attractRadius` and out again inside `attractCoreRadius`,
	 * with the total capped at unit length.
	 * Obstacles are few, so they are checked directly instead of via the grid.
	 */
	computeAttraction(entity: Entity): [number, number, number] {
		let ax = 0
		let ay = 0
		let az = 0

		const pulls = this.obstaclePulls
		if (this.attractWeight === 0 || pulls.length === 0) return [ax, ay, az]

		const outer = this.attractRadius
		const core = this.attractCoreRadius

		for (let i = 0, l = this.obstacleEntities.length; i < l; i++) {
			const pull = pulls[i]
			if (!(pull > 0)) continue

			const obstacle = this.obstacleEntities[i]
			const dx = obstacle.x - entity.x
			const dy = obstacle.y - entity.y
			const dz = obstacle.z - entity.z
			const d2 = dx * dx + dy * dy + dz * dz
			if (d2 >= outer * outer) continue

			const d = Math.sqrt(d2)
			if (d <= 0) continue

			const fadeOut = Math.min(1, (outer - d) / (outer - core))
			const fadeIn = Math.min(1, d / core)
			const s = (pull * fadeOut * fadeIn) / d
			ax += dx * s
			ay += dy * s
			az += dz * s
		}

		// Cap the total pull at unit length, so a boid near several pulling
		// obstacles is nudged, not dragged, and alignment still wins.
		const mag = Math.sqrt(ax * ax + ay * ay + az * az)
		if (mag > 1) {
			ax /= mag
			ay /= mag
			az /= mag
		}

		return [ax, ay, az]
	}

	/**
	 * Computes the pull back toward the world's middle. Distance is measured
	 * in the ellipsoid inscribed in the box, so the edge is round and the pull
	 * points at the centre: past `boundaryInner` it grows with the square of
	 * how far out the entity is.
	 */
	computeBoundary(entity: Entity): [number, number, number] {
		const hx = this.boundaryX / 2
		const hy = this.boundaryY / 2
		const hz = this.boundaryZ / 2
		const dx = entity.x - hx
		const dy = entity.y - hy
		const dz = entity.z - hz
		const r = Math.sqrt((dx / hx) ** 2 + (dy / hy) ** 2 + (dz / hz) ** 2)
		const inner = this.boundaryInner
		if (r <= inner) return [0, 0, 0]

		const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
		if (d <= 0) return [0, 0, 0]
		const t = (r - inner) / (1 - inner)
		const s = (t * t) / d
		return [-dx * s, -dy * s, -dz * s]
	}

	/**
	 * Computes obstacle avoidance vector for the given entity
	 * @param {Entity} entity
	 * @returns {Array} obstacle avoidance vector
	 */
	computeObstacles(entity: Entity) {
		let avoidX = 0
		let avoidY = 0
		let avoidZ = 0

		this.grid.getEntitiesInCube(
			entity.x,
			entity.y,
			entity.z,
			this.obstacleRadius,
			(currentObstacle) => {
				const distance = entity.getDistance(currentObstacle)
				if (
					distance > 0 &&
					currentObstacle.getType() == Entity.OBSTACLE_ENTITY &&
					distance < this.obstacleRadius
				) {
					const ox = entity.x - currentObstacle.x
					const oy = entity.y - currentObstacle.y
					const oz = entity.z - currentObstacle.z
					avoidX += ox / distance / distance
					avoidY += oy / distance / distance
					avoidZ += oz / distance / distance
				}
			}
		)

		return [avoidX, avoidY, avoidZ]
	}

	/**
	 * This methods serializes the whole boids controller with entities and
	 * returns as a simple object.
	 * @returns {Object} serialized BoidsController data
	 */
	serialize() {
		const flockEntities: unknown[] = []
		const obstacleEntities: unknown[] = []
		this.flockEntities.forEach((entity) => {
			flockEntities.push(entity.serialize())
		})

		this.obstacleEntities.forEach((entity) => {
			obstacleEntities.push(entity.serialize())
		})

		return {
			subDivisionCount: this.subDivisionCount,
			boundaryX: this.boundaryX,
			boundaryY: this.boundaryY,
			boundaryZ: this.boundaryZ,
			flockEntities,
			obstacleEntities,
			aligmentWeight: this.aligmentWeight,
			cohesionWeight: this.cohesionWeight,
			separationWeight: this.separationWeight,
			maxEntitySpeed: this.maxEntitySpeed,
			aligmentRadius: this.aligmentRadius,
			cohesionRadius: this.cohesionRadius,
			separationRadius: this.separationRadius,
			obstacleRadius: this.obstacleRadius,
		}
	}

	/**
	 * This methods serializes only the boids data for the given start and end indices.
	 * @param {Number} start
	 * @param {Number} end
	 * @returns {Object} serialized partial boids data
	 */
	serializeBoidsData(start = 0, end = this.flockEntities.length) {
		const flockEntities = []
		for (let i = start; i < end; i++) {
			flockEntities.push(this.flockEntities[i].serialize())
		}
		return { start, flockEntities }
	}

	/**
	 * Applies the serialized boids data.
	 * @param {Object} data
	 */
	applyBoidsData(data: { start: number; flockEntities: Entity[] }) {
		const { start, flockEntities } = data

		for (let i = 0; i < flockEntities.length; i++) {
			const entity = this.flockEntities[start + i]
			const updatedData = flockEntities[i]
			if (entity.id == updatedData.id) {
				entity.updateData(updatedData)
			} else {
				console.log('ids do not match!')
			}
		}
	}

	/**
	 * This static method deserializes a boids controller data
	 * and creates a new BoidsController instance.
	 * @param {Object} data
	 * @returns {BoidsController} deserialized BoidsController instance
	 */
	static deserialize(data: {
		boundaryX: number
		boundaryY: number
		boundaryZ: number
		subDivisionCount: number
		aligmentWeight: number
		cohesionWeight: number
		separationWeight: number
		maxEntitySpeed: number
		aligmentRadius: number
		cohesionRadius: number
		separationRadius: number
		obstacleRadius: number
		flockEntities: Entity[]
		obstacleEntities: Entity[]
	}) {
		const controller = new BoidsController(
			data.boundaryX,
			data.boundaryY,
			data.boundaryZ,
			data.subDivisionCount
		)
		controller.aligmentWeight = data.aligmentWeight
		controller.cohesionWeight = data.cohesionWeight
		controller.separationWeight = data.separationWeight
		controller.maxEntitySpeed = data.maxEntitySpeed
		controller.aligmentRadius = data.aligmentRadius
		controller.cohesionRadius = data.cohesionRadius
		controller.separationRadius = data.separationRadius
		controller.obstacleRadius = data.obstacleRadius

		data.flockEntities.forEach((entityData) => {
			const entity = Entity.deserialize(entityData)
			controller.addFlockEntity(entity)
		})

		data.obstacleEntities.forEach((entityData) => {
			const entity = Entity.deserialize(entityData)
			controller.addObstacleEntity(entity)
		})

		return controller
	}
}
