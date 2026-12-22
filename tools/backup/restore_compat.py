"""Compatibility for disposable stock PostgreSQL only. Never rewrite the archive."""
import re

# Only pg_dump TABLE blocks for the provider's dated Realtime partitions.
_HEADER = re.compile(rb"^-- (?:Data for )?Name: .*$", re.M)
_PARTITION = re.compile(rb"-- Name: (messages_[0-9]{4}_[0-9]{2}_[0-9]{2}); Type: TABLE; Schema: realtime; Owner: [^\r\n]+")
_OPTION = re.compile(
    rb"^ALTER TABLE (?:ONLY )?realtime\.(messages_[0-9]{4}_[0-9]{2}_[0-9]{2}) "
    rb"ALTER COLUMN [a-z_][a-z_0-9]* SET \(pg_attver\s*=\s*(?:[0-9]+|'[0-9]+')\);$", re.M)


def normalize_pre_data(sql):
    """Drop only standalone provider version hints, never data or mixed options."""
    out = []
    pos = count = 0
    headers = list(_HEADER.finditer(sql))
    for index, header in enumerate(headers):
        target = _PARTITION.fullmatch(header.group())
        if not target:
            continue
        end = headers[index+1].start() if index+1 < len(headers) else len(sql)
        for option in _OPTION.finditer(sql, header.end(), end):
            if option[1] == target[1]:
                out.append(sql[pos:option.start()])
                pos = option.end()
                count += 1
    out.append(sql[pos:])
    return b''.join(out), count
