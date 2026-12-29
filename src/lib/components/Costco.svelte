<script lang="ts">
	const duration = 20_000
	const interval = 20_000

	let costco = $state(false)

	$effect(() => {
		let timeoutId: ReturnType<typeof setTimeout>

		const flip = () => {
			// flip a coin
			if (Math.random() > 0.5) {
				costco = true
				timeoutId = setTimeout(() => {
					costco = false
					timeoutId = setTimeout(flip, interval)
				}, duration)
			} else {
				timeoutId = setTimeout(flip, interval)
			}
		}

		timeoutId = setTimeout(flip, 2000)

		return () => clearTimeout(timeoutId)
	})
</script>

{#if costco}
	<!-- Fixed, clipped overlay so the moving logo never affects page layout -->
	<div class="pointer-events-none fixed inset-0 z-10 overflow-hidden">
		<img
			class="costco absolute top-0 left-0 scale-[2.5] opacity-50"
			src="/costco.png"
			alt="Costco"
		/>
	</div>
{/if}

<style>
	.costco {
		animation: moveAcross 20s linear infinite;
	}

	@keyframes moveAcross {
		0% {
			left: -250vw;
		}
		100% {
			left: 200vw; /* Move off-screen to the right */
		}
	}
</style>
