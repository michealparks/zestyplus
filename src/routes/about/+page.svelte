<script>
	import { resolve } from '$app/paths'
</script>

<div
	class="absolute top-0 left-0 grid h-screen w-screen place-content-center"
	style="
		background-image: radial-gradient(at 100% 0%,hsla(135,34%,70%,.14) 0px,transparent 50%),radial-gradient(at 85% 100%,hsla(31,83%,50%,.14) 0px,transparent 50%);
		background-attachment: fixed;
		background-position: center;
		background-repeat: no-repeat;
		background-size: cover;
	"
>
	<div class="flex max-w-120 flex-col gap-2 p-4 text-white">
		<p>
			<strong class="text-error-500">zesty.plus</strong> is a music visualizer,
			inspired by what iTunes - or winamp - did back in the days of yore. What
			it does is simple: analyze incoming microphone data and produce fun
			doodles from it. It also has optional music service integration features,
			but that stuff isn't required if you just want a
			<strong class="text-primary-500">pure</strong>,
			<strong class="text-warning-500">organic</strong>,
			<strong class="text-success-500">regenerative</strong> experience.
		</p>

		<div class="flex gap-2">
			<a
				class="btn btn-sm preset-outlined-primary-500 text-primary-500 flex items-center gap-1"
				href={resolve('/')}
			>
				<span class="text-xs">←</span>
			</a>
			<a
				class="btn btn-sm preset-outlined-primary-500 text-primary-500 flex items-center gap-1"
				href={resolve('/is/lines')}
			>
				<span class="text-xs">get zesty</span> 🤌
			</a>
		</div>

		<div class="flex flex-col gap-2 pt-12 text-sm">
			<div>
				Emojis by <a
					class="underline underline-offset-4 hover:no-underline"
					href="https://emojikitchen.dev/"
					target="_blank"
				>
					Emoji Kitchen
				</a>
			</div>
			<div>
				Food, sea life and train models by <a
					class="underline underline-offset-4 hover:no-underline"
					href="https://quaternius.com"
					target="_blank"
				>
					Quaternius
				</a>
			</div>
			<div>
				"Old Television" model by <a
					class="underline underline-offset-4 hover:no-underline"
					href="https://sketchfab.com/3d-models/old-television-86c2567eddd0460cb3127be05cc66450"
					target="_blank"
				>
					Nathan Sioui
				</a>
				(<a
					class="underline underline-offset-4 hover:no-underline"
					href="https://creativecommons.org/licenses/by/4.0/"
					target="_blank"
				>
					CC BY 4.0
				</a>)
			</div>
			<div>
				Powered by <a
					class="underline underline-offset-4 hover:no-underline"
					target="_blank"
					href="https://svelte.dev"
				>
					Svelte
				</a>
				and
				<a
					class="underline underline-offset-4 hover:no-underline"
					target="_blank"
					href="https://threlte.xyz"
				>
					Threlte
				</a>
			</div>
		</div>
	</div>
</div>
