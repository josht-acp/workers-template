import { Worker } from "@notionhq/workers";
import { j } from "@notionhq/workers/schema-builder";

import {
	NDP_METHODS,
	SHALE_METHODS,
	densityPorosity,
	effectivePorosity,
	netPayFlag,
	neutronDensityPorosity,
	permeabilityTimur,
	shaleVolumeFromGR,
	waterSaturationArchie,
	waterSaturationSimandoux,
	type NDPMethod,
	type ShaleMethod,
} from "./petrophysics";

const worker = new Worker();
export default worker;

worker.tool("shaleVolume", {
	title: "Shale Volume from Gamma Ray",
	description:
		"Compute shale volume (Vsh) from a gamma ray reading. First derives the gamma ray index IGR = (GR - GRclean) / (GRshale - GRclean), then applies a chosen empirical correction. Use 'larionovTertiary' for Tertiary clastics, 'larionovOlder' for older / consolidated rocks, 'stieber' or 'clavier' for typical sand-shale sequences, and 'linear' for a raw IGR estimate.",
	schema: j.object({
		gr: j.number().describe("Gamma ray reading at the depth of interest (API units)."),
		grClean: j.number().describe("Gamma ray baseline for clean (non-shale) zones (API)."),
		grShale: j.number().describe("Gamma ray baseline for pure shale zones (API)."),
		method: j
			.string()
			.describe(
				`Empirical correlation. One of: ${SHALE_METHODS.join(", ")}. Default: linear.`,
			)
			.nullable(),
	}),
	outputSchema: j.object({
		igr: j.number(),
		vsh: j.number(),
		method: j.string(),
	}),
	execute: async (input) => {
		const method = (input.method ?? "linear") as ShaleMethod;
		if (!SHALE_METHODS.includes(method)) {
			throw new Error(
				`Invalid shale volume method "${method}". Use one of: ${SHALE_METHODS.join(", ")}.`,
			);
		}
		return shaleVolumeFromGR(input.gr, input.grClean, input.grShale, method);
	},
});

worker.tool("densityPorosity", {
	title: "Density Porosity",
	description:
		"Compute porosity from a bulk density log: phi = (rhoMatrix - rhoBulk) / (rhoMatrix - rhoFluid). Typical matrix densities (g/cc): sandstone 2.65, limestone 2.71, dolomite 2.87. Typical fluid densities: fresh mud 1.0, salt mud 1.1, gas ~0.7.",
	schema: j.object({
		rhoMatrix: j.number().describe("Matrix (grain) density in g/cc, e.g. 2.65 for sandstone."),
		rhoBulk: j.number().describe("Measured bulk density (RHOB) in g/cc."),
		rhoFluid: j.number().describe("Pore fluid density in g/cc, e.g. 1.0 for fresh water."),
	}),
	outputSchema: j.object({
		phi: j.number(),
	}),
	execute: async ({ rhoMatrix, rhoBulk, rhoFluid }) => ({
		phi: densityPorosity(rhoMatrix, rhoBulk, rhoFluid),
	}),
});

worker.tool("neutronDensityPorosity", {
	title: "Neutron-Density Porosity",
	description:
		"Combine neutron and density porosities. Use 'average' for typical liquid-filled reservoirs and 'rms' (root-mean-square) when gas effect is suspected — gas drives neutron porosity down and density porosity up, so the rms form gives a less-biased estimate.",
	schema: j.object({
		phiN: j.number().describe("Neutron porosity (fraction, 0..1)."),
		phiD: j.number().describe("Density porosity (fraction, 0..1)."),
		method: j
			.string()
			.describe(`Combination method. One of: ${NDP_METHODS.join(", ")}. Default: average.`)
			.nullable(),
	}),
	outputSchema: j.object({
		phi: j.number(),
		method: j.string(),
	}),
	execute: async (input) => {
		const method = (input.method ?? "average") as NDPMethod;
		if (!NDP_METHODS.includes(method)) {
			throw new Error(
				`Invalid neutron-density method "${method}". Use one of: ${NDP_METHODS.join(", ")}.`,
			);
		}
		return { phi: neutronDensityPorosity(input.phiN, input.phiD, method), method };
	},
});

worker.tool("effectivePorosity", {
	title: "Effective Porosity",
	description:
		"Strip the shale-bound porosity from a total porosity estimate: phiE = phiTotal - Vsh * phiShale. Use this when computing saturations in shaly intervals.",
	schema: j.object({
		phiTotal: j.number().describe("Total porosity (fraction)."),
		vsh: j.number().describe("Shale volume (fraction)."),
		phiShale: j.number().describe("Porosity of an adjacent shale (fraction). Often 0.3–0.45."),
	}),
	outputSchema: j.object({
		phiE: j.number(),
	}),
	execute: async ({ phiTotal, vsh, phiShale }) => ({
		phiE: effectivePorosity(phiTotal, vsh, phiShale),
	}),
});

worker.tool("waterSaturationArchie", {
	title: "Water Saturation (Archie)",
	description:
		"Archie's equation for water saturation in clean (non-shaly) formations: Sw = ((a * Rw) / (phi^m * Rt))^(1/n). Defaults a=1, m=2, n=2 are standard for clastics; carbonates often use m=2.0–2.2.",
	schema: j.object({
		rw: j.number().describe("Formation water resistivity in ohm·m."),
		rt: j.number().describe("True formation resistivity (deep log) in ohm·m."),
		phi: j.number().describe("Effective porosity (fraction)."),
		a: j.number().describe("Tortuosity factor. Default 1.").nullable(),
		m: j.number().describe("Cementation exponent. Default 2.").nullable(),
		n: j.number().describe("Saturation exponent. Default 2.").nullable(),
	}),
	outputSchema: j.object({
		sw: j.number(),
	}),
	execute: async (input) => ({
		sw: waterSaturationArchie({
			rw: input.rw,
			rt: input.rt,
			phi: input.phi,
			a: input.a ?? undefined,
			m: input.m ?? undefined,
			n: input.n ?? undefined,
		}),
	}),
});

worker.tool("waterSaturationSimandoux", {
	title: "Water Saturation (Simandoux, shaly sand)",
	description:
		"Simandoux equation for shaly sands. Solves the standard form (saturation exponent n = 2) as a quadratic in Sw: 1/Rt = (phi^m / (a * Rw)) * Sw^2 + (Vsh / Rsh) * Sw. Use this instead of Archie when Vsh is non-negligible (>~10–15%).",
	schema: j.object({
		rw: j.number().describe("Formation water resistivity in ohm·m."),
		rt: j.number().describe("True formation resistivity (deep log) in ohm·m."),
		rsh: j.number().describe("Resistivity of an adjacent shale in ohm·m."),
		phi: j.number().describe("Effective porosity (fraction)."),
		vsh: j.number().describe("Shale volume (fraction)."),
		a: j.number().describe("Tortuosity factor. Default 1.").nullable(),
		m: j.number().describe("Cementation exponent. Default 2.").nullable(),
	}),
	outputSchema: j.object({
		sw: j.number(),
	}),
	execute: async (input) => ({
		sw: waterSaturationSimandoux({
			rw: input.rw,
			rt: input.rt,
			rsh: input.rsh,
			phi: input.phi,
			vsh: input.vsh,
			a: input.a ?? undefined,
			m: input.m ?? undefined,
		}),
	}),
});

worker.tool("permeabilityTimur", {
	title: "Permeability (Timur)",
	description:
		"Timur (1968) empirical permeability estimate from porosity and irreducible water saturation: k [mD] = 0.136 * phi^4.4 / Swirr^2, with phi and Swirr expressed as percentages. Inputs here are fractions (0..1); the conversion to percent is done internally. Best in clean, well-sorted sandstones.",
	schema: j.object({
		phi: j.number().describe("Effective porosity (fraction, 0..1)."),
		swIrr: j.number().describe("Irreducible water saturation (fraction, 0..1)."),
	}),
	outputSchema: j.object({
		permeabilityMd: j.number(),
	}),
	execute: async ({ phi, swIrr }) => ({
		permeabilityMd: permeabilityTimur(phi, swIrr),
	}),
});

worker.tool("netPayFlag", {
	title: "Net Pay Flag",
	description:
		"Apply standard net-pay cutoffs to a single sample and report whether it qualifies as net pay. A sample is net pay when Vsh <= vshMax AND phi >= phiMin AND Sw <= swMax. Default cutoffs (Vsh<=0.4, phi>=0.08, Sw<=0.6) are reasonable starting points for clastics — tune to the field.",
	schema: j.object({
		vsh: j.number().describe("Shale volume (fraction)."),
		phi: j.number().describe("Effective porosity (fraction)."),
		sw: j.number().describe("Water saturation (fraction)."),
		vshMax: j.number().describe("Maximum Vsh cutoff. Default 0.4.").nullable(),
		phiMin: j.number().describe("Minimum porosity cutoff. Default 0.08.").nullable(),
		swMax: j.number().describe("Maximum Sw cutoff. Default 0.6.").nullable(),
	}),
	outputSchema: j.object({
		isPay: j.boolean(),
		passes: j.object({
			vsh: j.boolean(),
			phi: j.boolean(),
			sw: j.boolean(),
		}),
		cutoffs: j.object({
			vshMax: j.number(),
			phiMin: j.number(),
			swMax: j.number(),
		}),
	}),
	execute: async (input) =>
		netPayFlag({
			vsh: input.vsh,
			phi: input.phi,
			sw: input.sw,
			vshMax: input.vshMax ?? undefined,
			phiMin: input.phiMin ?? undefined,
			swMax: input.swMax ?? undefined,
		}),
});
