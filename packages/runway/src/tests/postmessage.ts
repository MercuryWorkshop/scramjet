import { basicTest, multiFrameTest } from "../testcommon.ts";

export default [
	basicTest({
		name: "postmessage-fake-target-sanity",
		js: `
            const messages = [];
            const fakeTarget = {
                postMessage: (msg) => messages.push(msg)
            };
            fakeTarget.postMessage("test");
            assertEqual(messages.length, 1, "postMessage should be called");
            assertEqual(messages[0], "test", "message should be correct");
        `,
	}),
	basicTest({
		name: "postmessage-no-arguments-throws",
		js: `
            // with no message the native throws its arity TypeError and
            // posts nothing - no envelope around an undefined message
            const received = [];
            const listener = new BroadcastChannel("postmessage-no-arguments");
            listener.onmessage = (event) => received.push(event.data);
            const { port1, port2 } = new MessageChannel();
            port2.onmessage = (event) => received.push(event.data);
            addEventListener("message", (event) => received.push(event.data));

            const targets = [
                ["Window", window],
                ["BroadcastChannel", new BroadcastChannel("postmessage-no-arguments")],
                ["MessagePort", port1],
            ];
            for (const [name, target] of targets) {
                let error = null;
                try {
                    target.postMessage();
                } catch (e) {
                    error = e;
                }
                assert(error instanceof TypeError, name + ".postMessage() should throw a TypeError");
            }

            await new Promise((resolve) => setTimeout(resolve, 100));
            assertEqual(received.length, 0, "nothing should be delivered");
        `,
	}),
	basicTest({
		name: "postmessage-sanity",
		js: `
            addEventListener("message", (event) => {
                assertEqual(event.data, "test", "message should be correct");
                pass();
            });
            postMessage("test");
        `,
		autoPass: false,
	}),
	basicTest({
		name: "postmessage-event-meta-sanity",
		js: `
            addEventListener("message", (event) => {
                assertEqual(event.isTrusted, true, "isTrusted should be true");
                assertEqual(event.source, window, "source should be correct");
                assertEqual(event.origin, new URL(document.URL).origin, "origin should be correct");
                pass();
            });
            postMessage("test");
        `,
		autoPass: false,
	}),
	basicTest({
		name: "postmessage-self-sanity",
		js: `
            addEventListener("message", (event) => {
                assertEqual(event.data, "test", "message should be correct");
                pass();
            });
            self.postMessage("test");
        `,
		autoPass: false,
	}),
	basicTest({
		name: "postmessage-self-event-meta-sanity",
		js: `
            addEventListener("message", (event) => {
                assertEqual(event.isTrusted, true, "isTrusted should be true");
                assertEqual(event.source, window, "source should be correct");
                assertEqual(event.origin, new URL(document.URL).origin, "origin should be correct");
                pass();
            });
            self.postMessage("test");
        `,
		autoPass: false,
	}),
	multiFrameTest({
		name: "postmessage-multi-frame-sanity",
		root: {
			js: () => `
                addEventListener("message", (event) => {
                    assertEqual(event.data, "test", "message should be correct");
                    pass();
                });
            `,
			subframes: [
				{
					id: "child",
					js: () => `
                        parent.postMessage("test");
                    `,
				},
			],
		},
	}),
	multiFrameTest({
		name: "postmessage-multi-frame-sanity-reverse",
		root: {
			js: () => `
                window.onload = () => {
                    frames[0].postMessage("test-reverse");
                };
            `,
			subframes: [
				{
					id: "child",
					js: () => `
                    addEventListener("message", (event) => {
                        assertEqual(event.data, "test-reverse", "message should be correct");
                        pass();
                    });
                    `,
				},
			],
		},
	}),
	multiFrameTest({
		name: "postmessage-multi-frame-sanity-cross",
		root: {
			js: () => `
                addEventListener("message", (event) => {
                    assertEqual(event.data, "test", "message should be correct");
                    pass();
                });
            `,
			subframes: [
				{
					originid: "cross",
					id: "child",
					js: () => `
                        parent.postMessage("test", "*");
                    `,
				},
			],
		},
	}),
	multiFrameTest({
		name: "postmessage-multi-frame-sanity-reverse-cross",
		root: {
			js: () => `
                window.onload = () => {
                    frames[0].postMessage("test-reverse", "*");
                };
            `,
			subframes: [
				{
					originid: "cross",
					id: "child",
					js: () => `
                        addEventListener("message", (event) => {
                            assertEqual(event.data, "test-reverse", "message should be correct");
                            pass();
                        });
                    `,
				},
			],
		},
	}),
];
