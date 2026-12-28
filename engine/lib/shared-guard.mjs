/**
 * shared-guard.mjs: the one answer to "is this the shared public repository?", for the tools that keep one person's private files.
 *
 * The shared repository (profile "feed") is public and holds no person's data. A coach who opens a clone of it to add an employer must not
 * be able to run the contacts tool, the page builder or the resume check there, because each of them writes a private file (the contacts,
 * the page, a resume's check) next to the code, and a `git add -A` would publish it. So each of them asks here first and stops with one
 * plain sentence. The generated workspace also carries a `.gitignore` for the same folders (engine/release/build-feed-workspace.mjs).
 */
import { LAYOUT } from './paths.mjs';

export const inSharedRepo = () => LAYOUT.profile === 'feed';
export const sharedRepoSentence = tool => `${tool} works on one person's search and keeps that person's private files, so it does nothing in the shared public repository (a file written here could be published by accident). Run it in your own client workspace.`;
