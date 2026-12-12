export declare const PORT: number;
/** Start the recon.log sink. Resolves to the server, or null if the port is already taken. */
export declare function startLogServer(): Promise<{ close(): void } | null>;
