let rewrites = 0
function $scramjet$rewrite(js) {
	rewrites++
	return js
}

function sloppy() {
	let local = 2
	assert(eval ("local") === 2)
	assert(eval/*c*/("local") === 2)
	assert(eval /* ( */ ("local") === 2)
	assert(eval
		("local") === 2)
	assert(eval ("local",) === 2)
	assert(eval (("local"), ("1")) === 2)
	assert(eval (...["local"]) === 2)
	assert(eval ( /* ) */ "local" // )
	) === 2)
	assert(eval (eval ("'local'")) === 2)
	eval ("var declared = 3")
	assert(declared === 3)
}
sloppy()
assert(rewrites === 11)

function strict() {
	"use strict"
	let local = 2
	assert(eval ("local") === 2)
	eval ("var declared = 3")
	assert(typeof declared === "undefined")
}
strict()
assert(rewrites === 13)

assert(eval () === undefined)
assert(eval() === undefined)
