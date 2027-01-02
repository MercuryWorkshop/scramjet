/**
 * The names of the attributes scramjet keeps for itself, for whatever hides
 * them (`client/attributes.ts`) or matches against them (`selectors.ts`).
 */

import { htmlRules } from "@/shared/htmlRules";
import { eventAttributes } from "@rewriters/html";
import {
	Object_create,
	Object_keys,
	String_indexOf,
	String_slice,
	String_startsWith,
	String_toLowerCase,
} from "@/shared/snapshot";

/**
 * The prefix on every attribute scramjet keeps for itself.
 *
 * Matched without the trailing dash when *hiding*, case-insensitively, so
 * nothing under the name can be read or written by a page however it spells
 * it. A trailing dash is required when computing a mirror, and that is the
 * only form we ever write.
 */
const INTERNAL_PREFIX = "scramjet-attr";
export const MIRROR_PREFIX = "scramjet-attr-";

/** Whether `qualifiedName` names an attribute of scramjet's own. */
export function isInternalAttribute(qualifiedName: string): boolean {
	return String_startsWith(String_toLowerCase(qualifiedName), INTERNAL_PREFIX);
}

/** The internal name mirroring `qualifiedName`. */
export function mirrorAttributeName(qualifiedName: string): string {
	return MIRROR_PREFIX + qualifiedName;
}

let mirrorable: Record<string, true> | undefined;

/**
 * Whether an attribute named `qualifiedName` can have a mirror: only one a
 * rule or an event handler rewrites does, under its own name or - through
 * `setAttributeNS` - under another prefix. Every other read skips looking
 * for one.
 */
export function mayBeMirrored(qualifiedName: string): boolean {
	if (!mirrorable) {
		const names: Record<string, true> = Object_create(null);
		for (const rule of htmlRules) {
			const keys = Object_keys(rule);
			for (const attribute of keys) {
				const key = String_toLowerCase(attribute);
				const colon = String_indexOf(key, ":");
				names[colon === -1 ? key : String_slice(key, colon + 1)] = true;
			}
		}
		for (const name of eventAttributes) names[name] = true;
		mirrorable = names;
	}
	const colon = String_indexOf(qualifiedName, ":");
	const local =
		colon === -1 ? qualifiedName : String_slice(qualifiedName, colon + 1);

	return mirrorable[String_toLowerCase(local)] === true;
}
