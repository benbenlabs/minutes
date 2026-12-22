/* Generated from the checked canonical vault implementation. Do not edit. */
export const nativeVaultCore: Readonly<{
    FORMAT: "minutes-vault";
    VERSION: 2;
    RECORD_FORMAT: "minutes-vault-record";
    RECOVERY_PREFIX: "MNRK2";
    LEGACY_FORMAT: "sureminutes-vault";
    LEGACY_VERSION: 1;
    LEGACY_RECORD_FORMAT: "sureminutes-vault-record";
    LEGACY_RECOVERY_PREFIX: "SMRK1";
    ITERATIONS: 600000;
    MAX_RECORD_BYTES: number;
    createVault: (passphrase: string) => Promise<{
        header: {
            format: string;
            version: number;
            vaultId: string;
            password: {
                kdf: string;
                iterations: number;
                salt: string;
                wrapped: {
                    iv: string;
                    data: string;
                };
                binding?: number;
            };
            recovery: {
                kdf: string;
                salt: string;
                wrapped: {
                    iv: string;
                    data: string;
                };
                binding?: number;
            };
            seal: {
                iv: string;
                data: string;
            };
        };
        dataKey: Uint8Array<ArrayBuffer>;
        recoveryCode: string;
    }>;
    generation: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }) => 1 | 2;
    validateHeader: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }) => void;
    importDataKey: (secret: Uint8Array<ArrayBuffer>) => Promise<CryptoKey>;
    verifyKey: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, dataKey: Uint8Array<ArrayBuffer>) => Promise<CryptoKey>;
    unlock: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, passphrase: string) => Promise<Uint8Array<ArrayBuffer>>;
    recover: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, recoveryCode: string) => Promise<Uint8Array<ArrayBuffer>>;
    changePassphrase: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, dataKey: Uint8Array<ArrayBuffer>, passphrase: string) => Promise<{
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }>;
    upgradeHeader: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, dataKey: Uint8Array<ArrayBuffer>, passphrase?: string) => Promise<{
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }>;
    sealRecord: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, slot: string, value: unknown) => Promise<{
        iv: string;
        data: string;
    } & {
        format: string;
        version: number;
        vaultId: string;
    }>;
    sealRecordText: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, slot: string, text: string) => Promise<{
        iv: string;
        data: string;
    } & {
        format: string;
        version: number;
        vaultId: string;
    }>;
    openRecord: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, slot: string, record: {
        iv: string;
        data: string;
    } & {
        format: string;
        version: number;
        vaultId: string;
    }) => Promise<unknown>;
    openRecordText: (header: any, key: any, slot: any, record: any) => Promise<string>;
    fingerprint: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }) => Promise<string>;
    digestValue: (value: unknown) => Promise<string>;
    canonicalJson: (value: unknown) => string;
    encode: (bytes: Uint8Array<ArrayBuffer>) => any;
    decode: (value: unknown, minBytes: number, maxBytes?: number) => Uint8Array<ArrayBuffer>;
}>;
export const nativeVaultBackup: Readonly<{
    FORMAT: "minutes-encrypted-backup";
    VERSION: 2;
    LEGACY_FORMAT: "sureminutes-encrypted-backup";
    LEGACY_VERSION: 1;
    isEnvelope: (format: unknown, version: unknown) => boolean;
    CHUNK_BYTES: number;
    MAX_FILE_BYTES: number;
    MAX_PLAINTEXT_BYTES: number;
    yieldForInput: (signal?: AbortSignal) => Promise<void>;
    matchesUtf8: (text: string, bytes: Uint8Array) => boolean;
    releaseScratch: (bytes: Uint8Array) => void;
    utf8Length: (text: string) => number;
    sealText: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, text: string, options?: {
        signal?: AbortSignal;
    }) => Promise<string>;
    openText: (text: string, credential: string, method?: "passphrase" | "recovery", options?: {
        signal?: AbortSignal;
    }) => Promise<string>;
    openTextWithKey: (text: string, header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, options?: {
        signal?: AbortSignal;
    }) => Promise<string>;
}>;
export const nativeVaultBackupSet: Readonly<{
    FORMAT: "minutes-encrypted-backup-set";
    VERSION: 2;
    LEGACY_FORMAT: "sureminutes-encrypted-backup-set";
    LEGACY_VERSION: 1;
    PART_BYTES: number;
    MAX_PLAINTEXT_BYTES: number;
    MAX_LAUNCH_PLAINTEXT_BYTES: number;
    accountLaunchText: (text: string, usedBytes?: number) => number;
    MAX_PARTS: number;
    MAX_PART_FILE_BYTES: number;
    MAX_MANIFEST_FILE_BYTES: number;
    MAX_FILE_BYTES: number;
    serializeFile: (input: {
        manifest: string;
        parts: string[];
    }) => string;
    serializeBlob: (input: {
        manifest: string;
        parts: string[];
    }) => Blob;
    parseFile: (text: string) => {
        manifest: string;
        parts: string[];
    };
    inspectHeader: (text: string) => {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    };
    sealFile: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, text: string, options?: {
        signal?: AbortSignal;
    }) => Promise<string>;
    sealBlob: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, text: string, options?: {
        signal?: AbortSignal;
    }) => Promise<Blob>;
    sealEntryBlob: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, text: string, options?: {
        signal?: AbortSignal;
    }) => Promise<{
        codec: string;
        plaintextBytes: number;
        textLength: number;
        sha256: any;
        body: any;
    }>;
    openFile: (text: string, credential: string, method?: "passphrase" | "recovery", options?: {
        signal?: AbortSignal;
    }) => Promise<string>;
    openFileWithKey: (text: string, header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, options?: {
        signal?: AbortSignal;
    }) => Promise<string>;
    sealText: (header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, text: string, options?: {
        signal?: AbortSignal;
    }) => Promise<{
        manifest: string;
        parts: string[];
    }>;
    openText: (input: {
        manifest: string;
        parts: string[];
    }, credential: string, method?: "passphrase" | "recovery", options?: {
        signal?: AbortSignal;
    }) => Promise<string>;
    openTextWithKey: (input: {
        manifest: string;
        parts: string[];
    }, header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, options?: {
        signal?: AbortSignal;
    }) => Promise<string>;
}>;
export const nativeReviewEvidence: Readonly<{
    PREFIX: "minutes:v3:review-evidence:";
    INDEX_KEY: "minutes:v3:review-evidence:index";
    CHUNK_CHARS: number;
    MAX_BATCH_CHUNKS: 8;
    MAX_BYTES: number;
    MAX_SOURCE_DEPTH: 8;
    isWellFormedText: (text: unknown) => any;
    describe: (text: any) => Promise<{
        id: string;
        byteLength: number;
        textLength: number;
        chunkCount: number;
    }>;
    compactBackup: (input: any) => any;
    expandBackup: (input: any) => any;
    verifySource: (text: any, sessionCore: any) => Promise<{
        sourceFormat: string;
        formatVersion: number;
        documentCount: number;
        editorCopyCount: number;
    } | {
        formatVersion: any;
        documentCount: any;
        editorCopyCount: any;
        sourceFormat?: undefined;
    }>;
    sourceDocuments: (input: any) => any;
    prepareSource: (text: any, sessionCore: any) => Promise<{
        upload: {
            descriptor: {
                id: string;
                byteLength: number;
                textLength: number;
                chunkCount: number;
            };
            state: "staged" | "committed";
            chunks: {
                index: number;
                text: string;
            }[];
        };
        source: any;
    }>;
    prepareSourceUpload: (text: any, sessionCore: any) => Promise<{
        descriptor: {
            id: string;
            byteLength: number;
            textLength: number;
            chunkCount: number;
        };
        state: "staged" | "committed";
        chunks: {
            index: number;
            text: string;
        }[];
    }>;
    validateUploadShape: (upload: {
        descriptor: {
            id: string;
            byteLength: number;
            textLength: number;
            chunkCount: number;
        };
        state: "staged" | "committed";
        chunks: {
            index: number;
            text: string;
        }[];
    }) => void;
    verifyUpload: (upload: {
        descriptor: {
            id: string;
            byteLength: number;
            textLength: number;
            chunkCount: number;
        };
        state: "staged" | "committed";
        chunks: {
            index: number;
            text: string;
        }[];
    }, sessionCore: any, depth?: number) => Promise<{
        sourceFormat: string;
        formatVersion: number;
        documentCount: number;
        editorCopyCount: number;
    } | {
        formatVersion: any;
        documentCount: any;
        editorCopyCount: any;
        sourceFormat?: undefined;
    }>;
    validateSnapshotShape: (value: any) => {
        committedCount: number;
        stagedCount: number;
    };
    validateSnapshot: (value: any, sessionCore: any) => Promise<{
        committedCount: number;
        stagedCount: number;
    }>;
    mergeSnapshots: (current: {
        formatVersion: 1;
        uploads: {
            descriptor: {
                id: string;
                byteLength: number;
                textLength: number;
                chunkCount: number;
            };
            state: "staged" | "committed";
            chunks: {
                index: number;
                text: string;
            }[];
        }[];
    }, incoming: {
        formatVersion: 1;
        uploads: {
            descriptor: {
                id: string;
                byteLength: number;
                textLength: number;
                chunkCount: number;
            };
            state: "staged" | "committed";
            chunks: {
                index: number;
                text: string;
            }[];
        }[];
    }, sessionCore: {
        inspectV2Document: Function;
    }) => Promise<{
        formatVersion: 1;
        uploads: {
            descriptor: {
                id: string;
                byteLength: number;
                textLength: number;
                chunkCount: number;
            };
            state: "staged" | "committed";
            chunks: {
                index: number;
                text: string;
            }[];
        }[];
    }>;
    snapshotChecksum: (snapshot: any) => Promise<string>;
    createRepository: (area: {
        get: Function;
        getKeys?: Function;
        set: Function;
    }, sessionCore: {
        inspectV2Document: Function;
    }) => Readonly<{
        begin(descriptor: any): Promise<any>;
        append(id: any, chunkIndex: any, text: any): Promise<any>;
        appendMany(id: any, chunks: any): Promise<any>;
        commit(id: any): Promise<any>;
        read(id: any): Promise<any>;
        readParsed(id: any): Promise<any>;
        hasRetainedData(): Promise<any>;
        list(): Promise<any>;
        exportAll(): Promise<any>;
        /** Read-only, backpressured traversal for the multi-payload exporter.
         * The visitor must not re-enter this repository or publish/download an
         * incomplete result. Finalize its writer ONLY after this method succeeds;
         * on any failure/cancellation discard that writer. One bounded source is
         * verified at a time, not one oversized aggregate snapshot.
         * @param {(upload:EvidenceUpload)=>Promise<void>|void} visit
         * @param {{signal?:AbortSignal}} [options] */
        exportUploads(visit: (upload: {
            descriptor: {
                id: string;
                byteLength: number;
                textLength: number;
                chunkCount: number;
            };
            state: "staged" | "committed";
            chunks: {
                index: number;
                text: string;
            }[];
        }) => Promise<void> | void, options?: {
            signal?: AbortSignal;
        }): Promise<any>;
        exportSnapshot(): Promise<any>;
    }>;
}>;
export const nativeVaultLibraryFile: Readonly<{
    MAGIC: "MNBNDL02";
    FORMAT: "minutes-encrypted-library";
    VERSION: 2;
    LEGACY_MAGIC: "SMBNDL01";
    LEGACY_FORMAT: "sureminutes-encrypted-library";
    LEGACY_VERSION: 1;
    isMagic: (value: string) => value is "MNBNDL02" | "SMBNDL01";
    MAX_ENTRY_BYTES: number;
    MAX_FILE_BYTES: number;
    MAX_ENTRIES: 2048;
    MAX_MANIFEST_BYTES: number;
    createWriter: (inputHeader: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, inputKey: CryptoKey, options?: {
        signal?: AbortSignal;
    }) => Readonly<{
        /** @param {string} text @returns {Promise<number>} */
        append: (text: string) => Promise<number>;
        /** @returns {Promise<Blob>} */
        finish: () => Promise<Blob>;
        close: () => void;
    }>;
    open: (file: Blob, credential: string, method?: "passphrase" | "recovery", options?: {
        signal?: AbortSignal;
    }) => Promise<Readonly<{
        entryCount: number;
        plaintextBytes: any;
        /** @param {number} index */
        read(index: number): Promise<string>;
        close: () => void;
    }>>;
    openWithKey: (file: Blob, header: {
        format: string;
        version: number;
        vaultId: string;
        password: {
            kdf: string;
            iterations: number;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        recovery: {
            kdf: string;
            salt: string;
            wrapped: {
                iv: string;
                data: string;
            };
            binding?: number;
        };
        seal: {
            iv: string;
            data: string;
        };
    }, key: CryptoKey, options?: {
        signal?: AbortSignal;
    }) => Promise<Readonly<{
        entryCount: number;
        plaintextBytes: any;
        /** @param {number} index */
        read(index: number): Promise<string>;
        close: () => void;
    }>>;
}>;
export const nativeVaultLibraryCatalog: Readonly<{
    FORMAT: "minutes-native-library";
    LEGACY_FORMAT: "sureminutes-native-library";
    VERSION: 1;
    GRAPH_VERSION: 2;
    REVIEW_VERSION: 3;
    MAX_CATALOG_BYTES: number;
    MAX_PART_BYTES: number;
    prepareDocument: (document: any, sessionCore: any) => any;
    writeNative: (input: {
        documents: Iterable<any> | AsyncIterable<any>;
        evidence: {
            exportUploads: Function;
        };
        sources?: {
            exportRecords: Function;
        };
        reviewRecords?: {
            exportRecords: Function;
        };
        exportedAt: string;
        extensionVersion: string;
    }, header: any, key: CryptoKey, sessionCore: any, options?: {
        signal?: AbortSignal;
    }) => Promise<Blob>;
    openNative: (reader: {
        entryCount: number;
        read: Function;
        close: Function;
    }, sessionCore: any, options?: {
        signal?: AbortSignal;
    }) => Promise<Readonly<{
        entryCount: any;
        documentCount: any;
        reviewRecordCount: any;
        committedCount: any;
        stagedCount: any;
        sourceCount: any;
        committedSourceCount: any;
        stagedSourceCount: any;
        readSource: (index: any) => Promise<any>;
        readSourceChunks: (sourceIndex: any, payloadIndex: any) => Promise<any>;
        readCatalog: () => Promise<any>;
        readPayload: (index: any) => Promise<any>;
        readDocument: (index: any) => Promise<any>;
        readUploadInfo: (index: any) => Promise<any>;
        readUpload: (index: any) => Promise<any>;
        readReviewRecord: (index: any) => Promise<any>;
        close: () => void;
    }>>;
}>;
export const nativeLibraryEvidence: Readonly<{
    PREFIX: "minutes:v3:library-evidence:";
    INDEX_KEY: "minutes:v3:library-evidence:index";
    FORMAT: "sureminutes-library-source";
    MAX_DESCRIPTOR_BYTES: number;
    describe: (reader: any, options?: {
        signal?: AbortSignal;
    }) => Promise<{
        id: string;
        format: string;
        version: number;
        entries: {
            id: any;
            byteLength: any;
            textLength: any;
            chunkCount: any;
        }[];
    }>;
    validateDescriptor: (input: any) => Promise<{
        id: string;
        format: string;
        version: number;
        entries: {
            id: any;
            byteLength: any;
            textLength: any;
            chunkCount: any;
        }[];
    }>;
    openNested: (parent: any, position: number, sessionCore: any, options?: {
        signal?: AbortSignal;
    }) => Promise<any>;
    createRepository: (area: {
        get: Function;
        getKeys: Function;
        set: Function;
    }, sessionCore: any) => Readonly<{
        begin(input: any): Promise<any>;
        appendMany(id: any, payloadIndex: any, chunks: any): Promise<any>;
        commit(id: any, options?: {}): Promise<any>;
        open(id: any, options?: {}): Promise<any>;
        list(): Promise<any>;
        /** Portable, backpressured record traversal. A consumer must finalize
         * ONLY after this promise succeeds, never on an individual source-end.
         * Never re-enter this repository from visit. No raw storage keys escape.
         * @param {Function} visit @param {Options} [options] */
        exportRecords(visit: Function, options?: {
            signal?: AbortSignal;
        }): Promise<any>;
    }>;
}>;
export const nativeTranscriptCore: Readonly<{
    SCHEMA_VERSION: 2;
    PROTOCOL_VERSION: 2;
    CAPTION_CHUNK_SIZE: 100;
    DEFAULT_TITLE: "Teams meeting";
    SPEAKER_KIND_LABELS: Readonly<{
        person: "Person";
        room: "Conference room";
        "dial-in": "Dial-in";
        group: "Shared device or group";
        unknown: "Unknown";
    }>;
    SPEAKER_KINDS: readonly string[];
    HEALTH_STATES: readonly string[];
    ANNOTATION_KINDS: readonly string[];
    SELECTORS: Readonly<{
        captionsRenderer: "[data-tid='closed-caption-renderer-wrapper'], [data-tid='closed-caption-v2-window-wrapper'], [data-tid='closed-captions-renderer'], [data-tid='closed-caption-renderer'], [data-tid*='closed-caption'][role='log']";
        captionRow: ".fui-ChatMessageCompact, [data-tid='closed-caption-item'], [data-tid='closed-caption-v2-caption-item']";
        author: "[data-tid='author'], [data-tid='closed-caption-speaker-name'], [class*='speakerName']";
        captionText: "[data-tid='closed-caption-text'], [data-tid='closed-caption-v2-caption-text'], [class*='captionText']";
        captionPanel: "[data-tid='closed-caption-default-text-wrapper'], [data-tid='closed-caption-default-text'], [data-tid='closed-captions-settings-menu-trigger-button'], [data-tid='captions-panel-dismiss-button']";
        callControls: "button[data-tid='hangup-main-btn'], button[data-tid='hangup-leave-button'], button[data-tid='hangup-end-meeting-button'], #hangup-button, [data-tid='call-controls']";
        title: "[data-tid='meeting-title'], [data-tid='call-title'], [data-tid='header-title'], h1[data-tid*='title']";
    }>;
    normalizeWhitespace: (value: any) => string;
    archiveSearchQuery: (value: any) => string;
    sanitizeTitle: (value: any) => string;
    titleFromTeamsDocument: (value: any) => string;
    isLikelyRowReset: (previousText: any, nextText: any, afterPause: any) => boolean;
    createDocument: (options: any) => {
        schemaVersion: 2;
        id: string;
        title: string;
        rawTitle: string;
        titleSource: "detected" | "custom";
        revision: number;
        captureStatus: "waiting" | "paused" | "ended" | "capturing";
        saveStatus: "error" | "saved" | "saving";
        startedAt: number;
        updatedAt: number;
        endedAt: number | null;
        captureHealth: {
            lastCaptionAt: number | null;
            lastSavedAt: number | null;
            lastSavedRevision: number;
            currentState: "waiting" | "paused" | "ended" | "captions-active" | "captions-off" | "selector-warning" | "meeting-unavailable" | "storage-error";
            timeline: Array<{
                id: string;
                state: "waiting" | "paused" | "ended" | "captions-active" | "captions-off" | "selector-warning" | "meeting-unavailable" | "storage-error";
                at: number;
            }>;
            replayWarningCount: number;
        };
        meetingBrief: {
            overview: string;
            updatedAt: number;
        };
        annotations: Array<{
            id: string;
            kind: "action" | "highlight" | "bookmark" | "decision" | "question";
            text: string;
            turnIds: string[];
            done: boolean;
            createdAt: number;
            updatedAt: number;
        }>;
        corrections: Array<{
            turnId: string;
            text: string;
            updatedAt: number;
        }>;
        glossary: Array<{
            id: string;
            term: string;
            replacement: string;
            createdAt: number;
            updatedAt: number;
        }>;
        provenance?: {
            kind: "combined";
            sourceSessionIds: string[];
            combinedAt: number;
        } | undefined;
        recoverySnapshots?: Array<{
            sourceSessionId: string;
            sourceRevision: number;
            snapshotUpdatedAt: number;
            recoveredAt: number;
        }> | undefined;
        captionDelivery?: {
            unconfirmedCount: number;
            updatedAt: number;
        } | undefined;
        speakers: {
            id: string;
            kind: "unknown" | "group" | "person" | "room" | "dial-in";
            displayName: string;
            rawLabels: string[];
        }[];
        captions: {
            id: string;
            sourceTurnId: string;
            rawSpeakerLabel: string;
            speakerId?: string | undefined;
            text: string;
            at: number;
            updatedAt: number;
        }[];
    };
    classifySpeaker: (label: any) => "unknown" | "person" | "room";
    speakerIdForLabel: (label: any) => string;
    findSpeaker: (document: any, speakerId: any) => any;
    ensureSpeaker: (document: any, rawLabel: any, preferredDisplayName: any) => {
        speaker: any;
        added: boolean;
    };
    applyObservation: (document: any, input: any) => {
        changed: boolean;
        code: string;
        index?: undefined;
        turn?: undefined;
        speakers?: undefined;
        operation?: undefined;
    } | {
        changed: boolean;
        index: any;
        turn: any;
        speakers: any[];
        operation: string;
        code?: undefined;
    };
    stageAudioObservation: (document: any, input: any) => {
        draft: any;
        change: {
            changed: boolean;
            code: string;
            index?: undefined;
            turn?: undefined;
            speakers?: undefined;
            operation?: undefined;
        } | {
            changed: boolean;
            index: any;
            turn: any;
            speakers: any[];
            operation: string;
            code?: undefined;
        };
        committed: () => void;
    };
    setCaptureStatus: (document: any, status: any, now: any) => {
        changed: boolean;
        code: string;
        status?: undefined;
        updatedAt?: undefined;
        endedAt?: undefined;
    } | {
        changed: boolean;
        status: any;
        updatedAt: any;
        endedAt: any;
        code?: undefined;
    };
    commandSession: (document: any, command: any, now: any) => {
        changed: boolean;
        code: string;
        status?: undefined;
        updatedAt?: undefined;
        endedAt?: undefined;
    } | {
        changed: boolean;
        status: any;
        updatedAt: any;
        endedAt: any;
        code?: undefined;
    };
    assignSpeaker: (document: any, options: any) => {
        changed: boolean;
        code: string;
        changedIndexes?: undefined;
        speaker?: undefined;
    } | {
        changed: boolean;
        changedIndexes: any[];
        speaker: any;
        code?: undefined;
    };
    mergeSpeakerLabels: (document: any, options: any) => {
        changed: boolean;
        code: string;
        changedIndexes?: undefined;
        speaker?: undefined;
    } | {
        changed: boolean;
        changedIndexes: any[];
        speaker: any;
        code?: undefined;
    };
    renameMeeting: (document: any, title: any, now: any) => {
        changed: boolean;
        code: string;
        title?: undefined;
        updatedAt?: undefined;
    } | {
        changed: boolean;
        title: string;
        updatedAt: any;
        code?: undefined;
    };
    updateDetectedTitle: (document: any, title: any, now: any) => {
        changed: boolean;
        code: string;
        title?: undefined;
        updatedAt?: undefined;
    } | {
        changed: boolean;
        title: any;
        updatedAt: any;
        code?: undefined;
    };
    setTurnCorrection: (document: any, options: any) => {
        changed: boolean;
        code: string;
        removed?: undefined;
        turnId?: undefined;
        updatedAt?: undefined;
        correction?: undefined;
    } | {
        changed: boolean;
        removed: boolean;
        turnId: any;
        updatedAt: any;
        code?: undefined;
        correction?: undefined;
    } | {
        changed: boolean;
        correction: {
            turnId: any;
            text: any;
            updatedAt: any;
        };
        code?: undefined;
        removed?: undefined;
        turnId?: undefined;
        updatedAt?: undefined;
    };
    resolvedText: (document: any, turn: any) => any;
    createTextResolver: (document: any) => (turn: any) => any;
    createSpeakerResolver: (document: any) => (turn: any) => any;
    upsertGlossary: (document: any, options: any) => {
        changed: boolean;
        code: string;
        entry?: undefined;
    } | {
        changed: boolean;
        entry: {
            id: any;
            term: string;
            replacement: string;
            createdAt: any;
            updatedAt: any;
        };
        code?: undefined;
    };
    removeGlossary: (document: any, id: any, now: any) => {
        changed: boolean;
        code: string;
        removed?: undefined;
    } | {
        changed: boolean;
        removed: any;
        code?: undefined;
    };
    updateMeetingBrief: (document: any, options: any) => {
        changed: boolean;
        code: string;
        meetingBrief?: undefined;
    } | {
        changed: boolean;
        meetingBrief: any;
        code?: undefined;
    };
    upsertAnnotation: (document: any, options: any) => {
        changed: boolean;
        code: string;
        annotation?: undefined;
    } | {
        changed: boolean;
        annotation: {
            turnIds: any[];
            id: any;
            kind: any;
            text: any;
            done: boolean;
            createdAt: any;
            updatedAt: any;
        };
        code?: undefined;
    };
    removeAnnotation: (document: any, id: any, now: any) => {
        changed: boolean;
        code: string;
        removed?: undefined;
    } | {
        changed: boolean;
        removed: any;
        code?: undefined;
    };
    speakerForTurn: (document: any, turn: any) => any;
    displayName: (document: any, turn: any) => any;
    wordCount: (text: any) => number;
    formatClock: (milliseconds: any) => string;
    recordCaptureState: (document: any, state: any, now: any) => {
        changed: boolean;
        code: string;
        state?: undefined;
        updatedAt?: undefined;
    } | {
        changed: boolean;
        state: any;
        updatedAt: any;
        code?: undefined;
    };
    markDurablySaved: (document: any, revision: any, now: any) => any;
    searchDocument: (document: any, query: any) => {
        match: boolean;
        reasons: any[];
        turnIds: any[];
    };
    interruptionCount: (document: any) => any;
    meetingReceipt: (document: any) => {
        durationMs: number;
        turnCount: any;
        speakerCount: number;
        lastCaptionAt: any;
        lastSavedAt: any;
        lastSavedRevision: number;
        interruptionCount: any;
        replayWarningCount: number;
        unconfirmedCaptionCount: any;
        assurance: string;
    };
    isImportedTurn: (turn: any) => boolean;
    isUntimedImport: (turn: any) => boolean;
    isManualNote: (item: any) => boolean;
    captionDeliveryWarning: (document: any) => string;
    combinedCaptionDelivery: (documents: any) => {
        unconfirmedCount: any;
        updatedAt: number;
    };
    exportFilename: (document: any, extension: any, options: any) => string;
    aiReadyTemplate: (document: any, type: any, customInstruction: any, options: any) => string;
    aiReadyPreview: (document: any, type: any, customInstruction: any, options: any) => {
        text: string;
        source: string;
        selectedIds: any;
    };
    combineArchivedDocuments: (documents: {
        schemaVersion: 2;
        id: string;
        title: string;
        rawTitle: string;
        titleSource: "detected" | "custom";
        revision: number;
        captureStatus: "waiting" | "paused" | "ended" | "capturing";
        saveStatus: "error" | "saved" | "saving";
        startedAt: number;
        updatedAt: number;
        endedAt: number | null;
        captureHealth: {
            lastCaptionAt: number | null;
            lastSavedAt: number | null;
            lastSavedRevision: number;
            currentState: "waiting" | "paused" | "ended" | "captions-active" | "captions-off" | "selector-warning" | "meeting-unavailable" | "storage-error";
            timeline: Array<{
                id: string;
                state: "waiting" | "paused" | "ended" | "captions-active" | "captions-off" | "selector-warning" | "meeting-unavailable" | "storage-error";
                at: number;
            }>;
            replayWarningCount: number;
        };
        meetingBrief: {
            overview: string;
            updatedAt: number;
        };
        annotations: Array<{
            id: string;
            kind: "action" | "highlight" | "bookmark" | "decision" | "question";
            text: string;
            turnIds: string[];
            done: boolean;
            createdAt: number;
            updatedAt: number;
        }>;
        corrections: Array<{
            turnId: string;
            text: string;
            updatedAt: number;
        }>;
        glossary: Array<{
            id: string;
            term: string;
            replacement: string;
            createdAt: number;
            updatedAt: number;
        }>;
        provenance?: {
            kind: "combined";
            sourceSessionIds: string[];
            combinedAt: number;
        } | undefined;
        recoverySnapshots?: Array<{
            sourceSessionId: string;
            sourceRevision: number;
            snapshotUpdatedAt: number;
            recoveredAt: number;
        }> | undefined;
        captionDelivery?: {
            unconfirmedCount: number;
            updatedAt: number;
        } | undefined;
        speakers: {
            id: string;
            kind: "unknown" | "group" | "person" | "room" | "dial-in";
            displayName: string;
            rawLabels: string[];
        }[];
        captions: {
            id: string;
            sourceTurnId: string;
            rawSpeakerLabel: string;
            speakerId?: string | undefined;
            text: string;
            at: number;
            updatedAt: number;
        }[];
    }[], options?: {
        id?: string;
        title?: string;
        now?: number;
    }) => {
        changed: true;
        document: {
            schemaVersion: 2;
            id: string;
            title: string;
            rawTitle: string;
            titleSource: "detected" | "custom";
            revision: number;
            captureStatus: "waiting" | "paused" | "ended" | "capturing";
            saveStatus: "error" | "saved" | "saving";
            startedAt: number;
            updatedAt: number;
            endedAt: number | null;
            captureHealth: {
                lastCaptionAt: number | null;
                lastSavedAt: number | null;
                lastSavedRevision: number;
                currentState: "waiting" | "paused" | "ended" | "captions-active" | "captions-off" | "selector-warning" | "meeting-unavailable" | "storage-error";
                timeline: Array<{
                    id: string;
                    state: "waiting" | "paused" | "ended" | "captions-active" | "captions-off" | "selector-warning" | "meeting-unavailable" | "storage-error";
                    at: number;
                }>;
                replayWarningCount: number;
            };
            meetingBrief: {
                overview: string;
                updatedAt: number;
            };
            annotations: Array<{
                id: string;
                kind: "action" | "highlight" | "bookmark" | "decision" | "question";
                text: string;
                turnIds: string[];
                done: boolean;
                createdAt: number;
                updatedAt: number;
            }>;
            corrections: Array<{
                turnId: string;
                text: string;
                updatedAt: number;
            }>;
            glossary: Array<{
                id: string;
                term: string;
                replacement: string;
                createdAt: number;
                updatedAt: number;
            }>;
            provenance?: {
                kind: "combined";
                sourceSessionIds: string[];
                combinedAt: number;
            } | undefined;
            recoverySnapshots?: Array<{
                sourceSessionId: string;
                sourceRevision: number;
                snapshotUpdatedAt: number;
                recoveredAt: number;
            }> | undefined;
            captionDelivery?: {
                unconfirmedCount: number;
                updatedAt: number;
            } | undefined;
            speakers: {
                id: string;
                kind: "unknown" | "group" | "person" | "room" | "dial-in";
                displayName: string;
                rawLabels: string[];
            }[];
            captions: {
                id: string;
                sourceTurnId: string;
                rawSpeakerLabel: string;
                speakerId?: string | undefined;
                text: string;
                at: number;
                updatedAt: number;
            }[];
        };
        warnings: string[];
    } | {
        changed: false;
        code: "select-two-archives" | "duplicate-archive" | "invalid-archive";
    };
    exportableDocument: (document: any) => {
        speakers: any;
        captions: any;
        provenance?: {
            kind: string;
            sourceSessionIds: any[];
            combinedAt: any;
        };
        recoverySnapshots?: any;
        captionDelivery?: {
            unconfirmedCount: any;
            updatedAt: any;
        };
        schemaVersion: number;
        id: any;
        title: any;
        rawTitle: any;
        titleSource: any;
        revision: any;
        captureStatus: any;
        saveStatus: any;
        startedAt: any;
        updatedAt: any;
        endedAt: any;
        captureHealth: any;
        meetingBrief: any;
        annotations: any;
        corrections: any;
        glossary: any;
    };
    toMarkdown: (document: any) => string;
    toLosslessJson: (document: any) => string;
    migrateV1: (value: any, options: any) => {
        schemaVersion: 2;
        id: string;
        title: string;
        rawTitle: string;
        titleSource: "detected" | "custom";
        revision: number;
        captureStatus: "waiting" | "paused" | "ended" | "capturing";
        saveStatus: "error" | "saved" | "saving";
        startedAt: number;
        updatedAt: number;
        endedAt: number | null;
        captureHealth: {
            lastCaptionAt: number | null;
            lastSavedAt: number | null;
            lastSavedRevision: number;
            currentState: "waiting" | "paused" | "ended" | "captions-active" | "captions-off" | "selector-warning" | "meeting-unavailable" | "storage-error";
            timeline: Array<{
                id: string;
                state: "waiting" | "paused" | "ended" | "captions-active" | "captions-off" | "selector-warning" | "meeting-unavailable" | "storage-error";
                at: number;
            }>;
            replayWarningCount: number;
        };
        meetingBrief: {
            overview: string;
            updatedAt: number;
        };
        annotations: Array<{
            id: string;
            kind: "action" | "highlight" | "bookmark" | "decision" | "question";
            text: string;
            turnIds: string[];
            done: boolean;
            createdAt: number;
            updatedAt: number;
        }>;
        corrections: Array<{
            turnId: string;
            text: string;
            updatedAt: number;
        }>;
        glossary: Array<{
            id: string;
            term: string;
            replacement: string;
            createdAt: number;
            updatedAt: number;
        }>;
        provenance?: {
            kind: "combined";
            sourceSessionIds: string[];
            combinedAt: number;
        } | undefined;
        recoverySnapshots?: Array<{
            sourceSessionId: string;
            sourceRevision: number;
            snapshotUpdatedAt: number;
            recoveredAt: number;
        }> | undefined;
        captionDelivery?: {
            unconfirmedCount: number;
            updatedAt: number;
        } | undefined;
        speakers: {
            id: string;
            kind: "unknown" | "group" | "person" | "room" | "dial-in";
            displayName: string;
            rawLabels: string[];
        }[];
        captions: {
            id: string;
            sourceTurnId: string;
            rawSpeakerLabel: string;
            speakerId?: string | undefined;
            text: string;
            at: number;
            updatedAt: number;
        }[];
    };
    hydrateDocument: (meta: any, captions: any, options: any) => any;
    inspectV2Document: (meta: any, captions: any, options: any) => {
        ok: boolean;
        code: string;
        message: string;
    } | {
        ok: boolean;
        document: {
            speakers: any;
            captions: any;
            provenance?: {
                kind: string;
                sourceSessionIds: any[];
                combinedAt: any;
            };
            recoverySnapshots?: any;
            captionDelivery?: {
                unconfirmedCount: any;
                updatedAt: any;
            };
            schemaVersion: number;
            id: any;
            title: any;
            rawTitle: any;
            titleSource: any;
            revision: any;
            captureStatus: any;
            saveStatus: any;
            startedAt: any;
            updatedAt: any;
            endedAt: any;
            captureHealth: any;
            meetingBrief: any;
            annotations: any;
            corrections: any;
            glossary: any;
        };
        addedFields: any[];
    };
    sameDocumentEvidence: (left: any, right: any) => any;
    suspectedReplayWindows: (captions: any, minimumWindow: any) => {
        originalStart: number;
        repeatedStart: number;
        length: number;
    }[];
    isVisibleSourceNode: (node: any) => boolean;
    visibilityChecker: () => (node: any) => boolean;
    scrapeCaptionRows: (rows: any, visible?: (node: any) => boolean, seenRows?: Set<any>, output?: any[]) => any[];
    scrapeCaptions: (doc: any) => any[];
}>;
