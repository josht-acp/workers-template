// Pure petrophysics calculations. Inputs and outputs use SI/standard log
// conventions: porosities and saturations are fractions (0..1), gamma ray in
// API units, resistivities in ohm·m, bulk/matrix/fluid densities in g/cc.
//
// Results are clamped to physical bounds where appropriate, since real log
// data routinely produces slightly out-of-range intermediate values.

export type ShaleMethod =
	| "linear"
	| "larionovTertiary"
	| "larionovOlder"
	| "stieber"
	| "clavier";

export type NDPMethod = "average" | "rms";

export const SHALE_METHODS: readonly ShaleMethod[] = [
	"linear",
	"larionovTertiary",
	"larionovOlder",
	"stieber",
	"clavier",
];

export const NDP_METHODS: readonly NDPMethod[] = ["average", "rms"];

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

export function gammaRayIndex(gr: number, grClean: number, grShale: number): number {
	if (grShale === grClean) return 0;
	return clamp01((gr - grClean) / (grShale - grClean));
}

export function shaleVolumeFromGR(
	gr: number,
	grClean: number,
	grShale: number,
	method: ShaleMethod = "linear",
): { igr: number; vsh: number; method: ShaleMethod } {
	const igr = gammaRayIndex(gr, grClean, grShale);
	let vsh: number;
	switch (method) {
		case "linear":
			vsh = igr;
			break;
		case "larionovTertiary":
			vsh = 0.083 * (Math.pow(2, 3.7 * igr) - 1);
			break;
		case "larionovOlder":
			vsh = 0.33 * (Math.pow(2, 2 * igr) - 1);
			break;
		case "stieber":
			vsh = igr / (3 - 2 * igr);
			break;
		case "clavier":
			vsh = 1.7 - Math.sqrt(Math.max(0, 3.38 - Math.pow(igr + 0.7, 2)));
			break;
		default: {
			const _exhaustive: never = method;
			throw new Error(`Unknown shale volume method: ${_exhaustive}`);
		}
	}
	return { igr, vsh: clamp01(vsh), method };
}

export function densityPorosity(
	rhoMatrix: number,
	rhoBulk: number,
	rhoFluid: number,
): number {
	const denom = rhoMatrix - rhoFluid;
	if (denom === 0) return 0;
	return clamp01((rhoMatrix - rhoBulk) / denom);
}

export function neutronDensityPorosity(
	phiN: number,
	phiD: number,
	method: NDPMethod = "average",
): number {
	if (method === "rms") {
		return clamp01(Math.sqrt((phiN * phiN + phiD * phiD) / 2));
	}
	return clamp01((phiN + phiD) / 2);
}

export function effectivePorosity(
	phiTotal: number,
	vsh: number,
	phiShale: number,
): number {
	return clamp01(phiTotal - vsh * phiShale);
}

export function waterSaturationArchie(args: {
	rw: number;
	rt: number;
	phi: number;
	a?: number;
	m?: number;
	n?: number;
}): number {
	const { rw, rt, phi, a = 1, m = 2, n = 2 } = args;
	if (phi <= 0 || rt <= 0) return 1;
	const sw = Math.pow((a * rw) / (Math.pow(phi, m) * rt), 1 / n);
	return clamp01(sw);
}

// Simandoux equation for shaly sands. Standard form fixes n = 2, which
// reduces the saturation equation to a quadratic in Sw.
export function waterSaturationSimandoux(args: {
	rw: number;
	rt: number;
	rsh: number;
	phi: number;
	vsh: number;
	a?: number;
	m?: number;
}): number {
	const { rw, rt, rsh, phi, vsh, a = 1, m = 2 } = args;
	if (phi <= 0 || rt <= 0) return 1;
	const A = Math.pow(phi, m) / (a * rw);
	if (A === 0) return 1;
	const B = rsh > 0 ? vsh / rsh : 0;
	const C = -1 / rt;
	const disc = B * B - 4 * A * C;
	if (disc < 0) return 1;
	const sw = (-B + Math.sqrt(disc)) / (2 * A);
	return clamp01(sw);
}

// Timur (1968): k [mD] = 0.136 * phi^4.4 / Swirr^2, with phi and Swirr in percent.
export function permeabilityTimur(phi: number, swIrr: number): number {
	if (swIrr <= 0 || phi <= 0) return 0;
	const phiPct = phi * 100;
	const swPct = swIrr * 100;
	return (0.136 * Math.pow(phiPct, 4.4)) / (swPct * swPct);
}

export function netPayFlag(args: {
	vsh: number;
	phi: number;
	sw: number;
	vshMax?: number;
	phiMin?: number;
	swMax?: number;
}): {
	isPay: boolean;
	passes: { vsh: boolean; phi: boolean; sw: boolean };
	cutoffs: { vshMax: number; phiMin: number; swMax: number };
} {
	const { vsh, phi, sw, vshMax = 0.4, phiMin = 0.08, swMax = 0.6 } = args;
	const passes = {
		vsh: vsh <= vshMax,
		phi: phi >= phiMin,
		sw: sw <= swMax,
	};
	return {
		isPay: passes.vsh && passes.phi && passes.sw,
		passes,
		cutoffs: { vshMax, phiMin, swMax },
	};
}
