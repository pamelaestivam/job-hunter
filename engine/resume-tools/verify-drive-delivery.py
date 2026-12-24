#!/usr/bin/env python3
"""
verify-drive-delivery.py <resume.txt> <exported.txt>

Gate 10, applied to the resume: verify what you ship to a human against the THING ITSELF,
not against our record of it.

## The failure this exists to catch, measured 2026-08-28

The only way a .docx reaches Drive is base64 through an agent's context, and an agent
re-emitting 8,580 characters of base64 is a transcription with a real error rate. A slip
inside a deflate stream does not reliably break anything loudly: the zip still unzipped,
`testzip()` still returned clean, the CRC still passed, LibreOffice still opened it, and
the delivered document read

    "Vendor calls, stock counts operainvoices."

where the attested source says

    "Vendor calls, stock counts, and invoices."

One phrase, deep on page two, in a document that by every local check was fine. Nothing in
the pipeline would have caught it, because every check ran against the local artifact and
the corruption happened in transit. Hence this: compare the text Drive actually holds
against `resume.txt`, which is the hash-attested content of record, and refuse anything
that is not character-identical once whitespace is normalised.

## Usage

Export the delivered Google Doc as text/plain, save it, then:

    python3 verify-drive-delivery.py applications/<dir>/resume.txt /tmp/exported.txt

Exit 0 and "delivery verified" means the document in Drive says exactly what was attested.
Any other exit means DO NOT give her the link: trash the document and upload again.

Normalisation is deliberately narrow. Drive's export uses CRLF, adds a BOM, and drops the
bullet glyphs that the .docx carries as list formatting rather than as text, so those are
normalised away. Nothing else is: a changed word, number, or punctuation mark is a failure,
because on this document those are the things worth failing over.
"""
import re
import sys
import unicodedata


def normalise(text):
    text = text.replace('﻿', '')
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    # Drive renders the .docx list formatting as plain paragraphs, so a leading bullet
    # glyph on either side is a formatting difference rather than a content one.
    text = re.sub(r'(?m)^[•●▪◦·o*-]\s+', '', text)
    # The rule under each section heading exports as a run of underscores (Drive turns the
    # paragraph border into an <hr>). That is the heading's formatting, not a line of text.
    text = re.sub(r'(?m)^_{3,}$', '', text)
    text = unicodedata.normalize('NFC', text)
    lines = [re.sub(r'[ \t]+', ' ', ln).strip() for ln in text.split('\n')]
    return [ln for ln in lines if ln]


def main(argv):
    if len(argv) != 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    want = normalise(open(argv[0], encoding='utf-8').read())
    got = normalise(open(argv[1], encoding='utf-8').read())

    if want == got:
        print(f'delivery verified: {len(want)} line(s) match the attested resume exactly')
        return 0

    print('DELIVERY DOES NOT MATCH THE ATTESTED RESUME')
    print(f'  attested: {len(want)} line(s)   delivered: {len(got)} line(s)')
    print()
    # Report the first divergence precisely: on a transcription slip the corruption is
    # usually one phrase, and naming it is the difference between "something is wrong"
    # and knowing whether it is a bullet glyph or her employment history.
    shown = 0
    for i in range(max(len(want), len(got))):
        w = want[i] if i < len(want) else '<missing>'
        g = got[i] if i < len(got) else '<missing>'
        if w != g:
            print(f'  line {i + 1}:')
            print(f'    attested : {w}')
            print(f'    delivered: {g}')
            shown += 1
            if shown >= 5:
                print('  ... further differences not shown')
                break
    print()
    print('Do NOT send this link. Trash the document in Drive and upload it again.')
    return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
