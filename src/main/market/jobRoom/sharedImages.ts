/**
 * The system files a Linux room boots: one private copy of each, shared by
 * every room of the same jobs' folder.
 *
 * ext4 cannot clone a file. A copy for each room wrote about 350 MB every
 * time, and each service on offer is checked in a room of its own about once a
 * minute. Here a copy is written once, and after that only read.
 *
 *   .room-images/<sha256>/image        the copy
 *   .room-images/<sha256>/use-run-...  the mark of a room that has it open
 *   .room-images/new-run-...           a copy being made
 *   .room-images/old-...               a copy on its way out
 *
 * Every check and every job is a program of its own, and several may start at
 * once. So a copy is made under another name and gets its own in one rename,
 * which never takes the place of a copy that is there. It is always the folder
 * that is renamed, never the file in it: to a room that has the file open,
 * that would look like a change of the file (`ownFilesProblem`).
 *
 * Nothing is trusted for being here. Each room checks the whole copy through a
 * descriptor of its own, keeps that open and boots from it.
 */

import { randomBytes } from "node:crypto";
import { constants, existsSync, lstatSync, readdirSync, renameSync, rmSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, open, rename, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { abandonedJobRoom, jobScratchPrefix } from "./jobOwner.js";
import { checkedThrough, RoomImageError, RoomUnavailable, sameIdentity, type FileIdentity, type ManifestFile } from "./room.js";

/** In the jobs' folder: a folder for each system file its rooms boot. */
export const SHARED_IMAGES = ".room-images";
const IMAGE = "image";
/** A copy no room has opened for this long is deleted. Not sooner: making it again writes it whole. */
export const UNUSED_IMAGE_MS = 24 * 60 * 60_000;
/** How often one room may find a copy changed or gone before it gives up. */
const MAX_TRIES = 3;
/** Not through a link, and not waiting where a pipe is in the file's place. */
const TO_READ = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** A system file as it was installed, and what this build's pin says it must be. */
export interface InstalledImage {
  readonly from: string;
  readonly pin: ManifestFile;
  readonly what: string;
}

export interface SharedImage {
  /** The copy as this room checked it, held open: what boots, whatever its name leads to later. */
  readonly handle: FileHandle;
  readonly identity: FileIdentity;
  /** Beside the copy while the room is open: a copy with a live mark is not deleted. */
  readonly mark: string;
}

const notCopied = (what: string): RoomUnavailable => new RoomUnavailable(`the ${what} could not be copied into the room`);

/** The shared copy of one system file, made if it is not there, checked for this room. */
export async function openSharedImage(rooms: string, image: InstalledImage): Promise<SharedImage> {
  const images = join(rooms, SHARED_IMAGES);
  const folder = join(images, image.pin.sha256);
  const path = join(folder, IMAGE);
  for (let tries = 1; ; tries += 1) {
    if (!existsSync(folder)) await makeCopy(images, image);
    let mark: string | undefined;
    let handle: FileHandle | undefined;
    try {
      mark = await mkdtemp(jobScratchPrefix(join(folder, "use")));
      handle = await open(path, TO_READ);
      const identity = await checkedThrough(handle, path, image.pin, image.what);
      // With the mark still beside the copy that was checked, no clean-up deletes it from here on.
      if (existsSync(mark) && sameIdentity(identity, lstatSync(path, { bigint: true }))) return { handle, identity, mark };
      throw new RoomUnavailable(`the ${image.what} was replaced while the room opened`);
    } catch (error) {
      await handle?.close();
      if (mark !== undefined && existsSync(mark)) {
        // This copy is no longer what it was made as. It is never booted: it goes, and is made again.
        rmSync(mark, { recursive: true, force: true });
        retire(images, image.pin.sha256);
      }
      if (tries === MAX_TRIES) throw error instanceof RoomUnavailable ? error : notCopied(image.what);
    }
  }
}

/** The installed file is checked before it is copied: a wrong one is refused with nothing written. */
async function makeCopy(images: string, { from, pin, what }: InstalledImage): Promise<void> {
  let made: string | undefined;
  try {
    const installed = await open(from, TO_READ);
    try {
      await checkedThrough(installed, from, pin, what);
    } finally {
      await installed.close();
    }
    await mkdir(images, { recursive: true, mode: 0o700 });
    made = await mkdtemp(jobScratchPrefix(join(images, "new")));
    // On a disk with clones (btrfs, XFS) not even this writes the file.
    await copyFile(from, join(made, IMAGE), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    await chmod(join(made, IMAGE), 0o600);
    await rename(made, join(images, pin.sha256));
  } catch (error) {
    if (error instanceof RoomImageError) throw error;
    // Another room's copy got the name first: that one is used.
    if (!existsSync(join(images, pin.sha256))) throw notCopied(what);
  } finally {
    if (made !== undefined) await rm(made, { recursive: true, force: true });
  }
}

/** Whether an open room has its mark here. The marks of programs that are gone are dropped. */
function inUse(folder: string): boolean {
  let used = false;
  for (const name of readdirSync(folder)) {
    if (!name.startsWith("use-")) continue;
    const mark = join(folder, name);
    if (abandonedJobRoom(name, 0, 0, mark)) rmSync(mark, { recursive: true, force: true });
    else used = true;
  }
  return used;
}

/** Take a copy's name away, then delete it, or leave that to a later clean-up while a room has it open. */
function retire(images: string, name: string): void {
  const old = join(images, `old-${randomBytes(6).toString("hex")}`);
  try {
    renameSync(join(images, name), old);
    if (!inUse(old)) rmSync(old, { recursive: true, force: true });
  } catch {
    // Another room took it away first.
  }
}

/**
 * Delete the copies no room has used for a day, and what programs that were
 * cut off left here. Runs as a room opens, and as the app and earning start.
 * Never throws.
 */
export function reclaimSharedImages(rooms: string, now: number = Date.now()): void {
  const images = join(rooms, SHARED_IMAGES);
  let names: string[];
  try {
    names = readdirSync(images);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(images, name);
    try {
      if (name.startsWith("new-")) {
        if (abandonedJobRoom(name, 0, now, path)) rmSync(path, { recursive: true, force: true });
        continue;
      }
      // The folder changes as a room leaves its mark and takes it away, so this is when the copy was last used.
      const unused = now - lstatSync(path).mtimeMs;
      if (inUse(path)) continue;
      if (name.startsWith("old-")) rmSync(path, { recursive: true, force: true });
      else if (unused >= UNUSED_IMAGE_MS) retire(images, name);
    } catch {
      // Gone already, or not ours to remove.
    }
  }
}
