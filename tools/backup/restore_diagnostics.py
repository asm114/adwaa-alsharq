"""Allowlisted PostgreSQL failure facts. Never serialize SQL, DETAIL, rows or raw stderr."""
import hashlib
import re

# Only stable PostgreSQL error templates may cross the public-log boundary.
PATTERNS=(
 ('UNDEFINED_TABLE',r'relation .* does not exist'),
 ('UNDEFINED_FUNCTION',r'function .* does not exist'),
 ('UNDEFINED_TYPE',r'type .* does not exist'),
 ('UNDEFINED_COLUMN',r'column .* does not exist'),
 ('DEPENDENT_OBJECTS',r'cannot drop .* because other objects depend on it'),
 ('INSUFFICIENT_PRIVILEGE',r'permission denied|must be (?:owner|superuser)|must have .* privilege'),
 ('EXTENSION_UNAVAILABLE',r'extension .* is not available|could not open extension control file'),
 ('EXTENSION_VERSION_UNAVAILABLE',r'has no installation script nor update path|has no update path|has no installation script'),
 ('UNRECOGNIZED_CONFIGURATION',r'unrecognized configuration parameter'),
 ('DUPLICATE_OBJECT',r'already exists'),
 ('UNIQUE_VIOLATION',r'duplicate key value violates unique constraint|could not create unique index'),
 ('FOREIGN_KEY_VIOLATION',r'violates foreign key constraint'),
 ('CHECK_VIOLATION',r'violates check constraint'),
 ('NOT_NULL_VIOLATION',r'violates not-null constraint'),
 ('INCOMPATIBLE_ARCHIVE',r'unsupported version .* in file header'),
 ('INVALID_COLLATION',r'collation .* does not exist|collation version mismatch'),
 ('READ_ONLY_TARGET',r'cannot execute .* in a read-only transaction'),
 ('RESOURCE_LIMIT',r'no space left on device|out of shared memory|out of memory'),
 ('DATA_EXCEPTION',r'invalid input syntax|out of range|invalid byte sequence'),
 ('INVALID_RELATION_OPTION',r'unrecognized parameter\s+"|invalid value for storage parameter\s+"'),
 ('INVALID_CONFIGURATION_VALUE',r'invalid value for parameter\s+"'),
 ('INVALID_LOCALE',r'invalid locale name|invalid LC_COLLATE locale name|invalid LC_CTYPE locale name'),
 ('INVALID_TYPE_MODIFIER',r'type modifier .* (?:not allowed|must be|invalid)|invalid type modifier'),
)
RESTORE_APPLICATION='adwaa_isolated_pg_restore'
RESTORE_SOURCE_FILES={
 'reloptions.c':'RELATION_OPTIONS',
 'tablecmds.c':'TABLE_DEFINITION',
 'parse_utilcmd.c':'UTILITY_STATEMENT_PARSER',
 'parse_type.c':'TYPE_PARSER',
 'pg_locale.c':'LOCALE',
 'guc.c':'CONFIGURATION',
 'guc_funcs.c':'CONFIGURATION',
 'postinit.c':'CONNECTION_STARTUP',
 'extension.c':'EXTENSION',
}
OBJECT_TYPES=frozenset(('TABLE','TABLE DATA','INDEX','CONSTRAINT','FK CONSTRAINT','EXTENSION',
 'FUNCTION','PROCEDURE','VIEW','MATERIALIZED VIEW','MATERIALIZED VIEW DATA','SEQUENCE','DEFAULT',
 'TRIGGER','POLICY','ACL','SCHEMA','TYPE','DOMAIN','COMMENT','SEQUENCE SET'))

def decode(value):
 return value.decode('utf-8','replace') if isinstance(value,bytes) else str(value or '')

def summarize(stderr,server_log=b'',scoped=False):
 text=decode(stderr);server=decode(server_log)
 facts={'diagnostic_version':2,'categories':[],
        'stderr_sha256':hashlib.sha256(text.encode()).hexdigest()}
 if scoped:
  prefix='['+RESTORE_APPLICATION+'] '
  server='\n'.join(line[len(prefix):] for line in server.splitlines() if line.startswith(prefix))
  # Classify primary errors, not SQL, rows, hints, or DETAIL.
  messages='\n'.join(line for line in text.splitlines() if 'ERROR:' in line or 'FATAL:' in line or line.startswith('pg_restore: error:'))
 else:
  messages=text
 for name,pattern in PATTERNS:
  if re.search(pattern,messages,re.I):facts['categories'].append(name)
 if not facts['categories']:facts['categories']=['POSTGRES_ERROR_UNCLASSIFIED']
 states=sorted(set(re.findall(r'^(?:ERROR|FATAL|PANIC):\s+([0-9A-Z]{5}):',server,re.M)))
 if states:facts['sqlstates']=states[:10]
 if scoped:
  files=re.findall(r'^LOCATION:\s+[a-zA-Z_][a-zA-Z0-9_]*,\s*([a-zA-Z_][a-zA-Z0-9_]*\.c):\d+\s*$',server,re.M)
  locations=sorted({RESTORE_SOURCE_FILES[file] for file in files if file in RESTORE_SOURCE_FILES})
  if locations:facts['locations']=locations
 toc=re.findall(r'from TOC entry (\d+); (\d+) (\d+) ([A-Z ]+) (.*)',text)
 if toc:
  entry,catalog,oid,kind,identity=toc[-1]
  facts['archive_entry']={'id':int(entry),'catalog_oid':int(catalog),'object_oid':int(oid),
   'kind':kind.strip() if kind.strip() in OBJECT_TYPES else 'OTHER',
   'identity_sha256':hashlib.sha256(identity.strip().encode()).hexdigest()}
 # Names can themselves contain customer information. Return only identity
 # fingerprints, never names, SQL literals, RAISE text, COPY rows or credentials.
 lines=[line for line in text.splitlines() if 'ERROR:' in line or 'FATAL:' in line]
 if lines:
  identifiers=re.findall(r'"([^"\n]+)"',lines[-1])
  facts['identifier_sha256']=[hashlib.sha256(x.encode()).hexdigest() for x in identifiers[:8]]
 return facts
