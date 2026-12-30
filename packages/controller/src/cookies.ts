import { CookieJar, type Cookie } from "@mercuryworkshop/scramjet";

const DATABASE = "__scramjet_controller";
const STORE = "state";
/** Where controllers used to keep their whole jar, as one record. */
const WHOLE_JAR = "cookies";
const CHANNEL = "__scramjet_controller_channel";
/** How long deleted and expired cookies are remembered. */
const FORGET_AFTER = 24 * 60 * 60 * 1000;
/** Between two changes in one millisecond. Small, so a burst stays near the clock. */
const TICK = 0.001;

/** What a tab did to the cookies, and when: the newer record wins. */
type CookieRecord = { time: number; tab: string } & (
	| { id: string; cookie: Cookie | null }
	| { clearedSince: number }
);

const keyOf = (record: CookieRecord) =>
	"id" in record ? `cookie:${record.id}` : `clear:${record.time}:${record.tab}`;

/** Two tabs can write at the same moment; their ids decide then. */
const isNewer = (a: CookieRecord, b: CookieRecord | undefined) =>
	!b || a.time > b.time || (a.time === b.time && a.tab >= b.tab);

/** Clears first, then cookies in the order they are sent in: oldest first. */
const inOrder = (a: CookieRecord, b: CookieRecord) =>
	createdOf(a) - createdOf(b) || a.time - b.time;

const createdOf = (record: CookieRecord) =>
	"id" in record ? (record.cookie?.created ?? 0) : -1;

const isCleared = (record: CookieRecord, by: CookieRecord) =>
	"clearedSince" in by &&
	"id" in record &&
	record.time <= by.time &&
	createdOf(record) >= by.clearedSince;

const isExpired = ({ expires }: Cookie) =>
	expires !== undefined && expires < Date.now();

/** Whether a record is over a day old and has no live cookie in it. */
const isForgotten = (record: CookieRecord) => {
	const live = "id" in record && record.cookie && !isExpired(record.cookie);

	return !live && record.time < Date.now() - FORGET_AFTER;
};

function result<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

/** Runs `use` in one transaction, which no other tab can write in between. */
async function transact(use: (store: IDBObjectStore) => Promise<void>) {
	const request = indexedDB.open(DATABASE, 1);
	request.onupgradeneeded = () => request.result.createObjectStore(STORE);
	const database = await result(request);
	try {
		const transaction = database.transaction(STORE, "readwrite");
		const done = new Promise<void>((resolve, reject) => {
			transaction.oncomplete = () => resolve();
			transaction.onabort = () => reject(transaction.error);
		});
		await Promise.all([use(transaction.objectStore(STORE)), done]);
	} finally {
		database.close();
	}
}

async function putIfNewer(store: IDBObjectStore, record: CookieRecord) {
	const key = keyOf(record);
	if (isNewer(record, await result(store.get(key)))) store.put(record, key);
}

/**
 * Keeps a jar stored, and in step with the jars of other tabs. Tabs store and
 * tell each other single changes, never a whole jar, so none can undo what it
 * hasn't heard of.
 */
export class CookieStorage {
	/** The jar as it was stored is in it. */
	readonly loaded: Promise<void>;
	/** The newest record under each key. */
	private records = new Map<string, CookieRecord>();
	private clears: CookieRecord[] = [];
	private unsaved = new Map<string, CookieRecord>();
	/** The last save asked for, and whether it has still to begin. */
	private saving = Promise.resolve();
	private saveQueued = false;
	private channel = new BroadcastChannel(CHANNEL);
	/**
	 * The newest time given or seen. The next change is newer still, also when
	 * the clock was set back.
	 */
	private now = 0;

	constructor(
		private jar: CookieJar,
		tab: string
	) {
		jar.onchange = (change) => {
			this.now = Math.max(this.now + TICK, Date.now());
			const record = { ...change, time: this.now, tab };
			this.merge(record);
			this.unsaved.set(keyOf(record), record);
			void this.saved();
		};
		// before loading: what is stored after the load is announced here
		this.channel.onmessage = ({ data }) => {
			// a tab with an older controller announces something else
			if (Array.isArray(data)) for (const record of data) this.merge(record);
		};
		this.loaded = transact((store) => this.load(store)).catch((error) =>
			console.error("Failed to load cookies:", error)
		);
	}

	/** Resolves once every change so far is stored and other tabs are told. */
	saved(): Promise<void> {
		if (this.unsaved.size && !this.saveQueued) {
			this.saveQueued = true;
			this.saving = this.saving.then(() => this.save());
		}
		return this.saving;
	}

	private async save() {
		this.saveQueued = false;
		const records = [...this.unsaved.values()];
		this.unsaved.clear();
		await transact(async (store) => {
			for (const record of records) {
				await putIfNewer(store, record);
				if (!("clearedSince" in record)) continue;
				for (const stored of await result(store.getAll()))
					if (isCleared(stored, record)) store.delete(keyOf(stored));
			}
		}).catch((error) => console.error("Failed to store cookies:", error));
		this.channel.postMessage(records);
	}

	private async load(store: IDBObjectStore) {
		const whole = await result(store.get(WHOLE_JAR));
		if (whole) {
			const jar = new CookieJar();
			jar.load(whole.cookies);
			const cookies = Object.entries<Cookie>(JSON.parse(jar.dump()));
			for (const [i, [id, cookie]] of cookies.entries()) {
				// it doesn't say when a value was written, so any record is newer
				const time = (cookie.created ?? 0) + i * TICK;
				await putIfNewer(store, { id, cookie, time, tab: "" });
			}
			store.delete(WHOLE_JAR);
		}
		for (const record of (await result(store.getAll())).sort(inOrder)) {
			if (isForgotten(record) || !this.merge(record))
				store.delete(keyOf(record));
		}
	}

	/** Takes a record in, unless a newer one is known. */
	private merge(record: CookieRecord): boolean {
		const key = keyOf(record);
		if (!isNewer(record, this.records.get(key))) return false;
		if (this.clears.some((clear) => isCleared(record, clear))) return false;
		this.now = Math.max(this.now, record.time);
		this.records.set(key, record);
		if ("id" in record) {
			this.jar.apply(record.id, record.cookie);
			return true;
		}
		this.clears.push(record);
		for (const known of this.records.values()) {
			if (!("id" in known) || !isCleared(known, record)) continue;
			this.records.delete(keyOf(known));
			this.jar.apply(known.id, null);
		}
		return true;
	}
}
