/** The only data classes that exist. Only the data store may assign one to a record (I7). */
export const DATA_CLASSES = ["public", "internal", "confidential"] as const;

export type DataClass = (typeof DATA_CLASSES)[number];
