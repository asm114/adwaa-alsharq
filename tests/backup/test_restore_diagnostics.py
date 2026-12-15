import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'tools/backup'))
from restore_diagnostics import summarize
class RestoreDiagnosticTests(unittest.TestCase):
 def test_no_statement_literals_identifiers_or_secrets_escape(self):
  raw=b'''pg_restore: from TOC entry 42; 1259 123 TABLE DATA private_customer_table private_role
pg_restore: error: could not execute query: ERROR: relation "private_table" does not exist
DETAIL: Key (phone)=(0501234567) private-secret postgres://user:password@host
Command was: INSERT INTO private_table VALUES('private-row');'''
  report=summarize(raw,b'ERROR: 42P01: relation "private_table" does not exist\nSTATEMENT: private-secret')
  rendered=json.dumps(report)
  for secret in ['private_table','private_customer','private_role','0501234567','private-secret','postgres://','private-row']:
   self.assertNotIn(secret,rendered)
  self.assertEqual(report['categories'],['UNDEFINED_TABLE'])
  self.assertEqual(report['sqlstates'],['42P01'])
  self.assertEqual(report['archive_entry']['id'],42)
 def test_unknown_error_text_is_not_logged(self):
  report=summarize(b'ERROR: customer secret or password must not escape')
  self.assertEqual(report['categories'],['POSTGRES_ERROR_UNCLASSIFIED'])
  self.assertNotIn('password',json.dumps(report))
 def test_archive_version_and_privilege_errors_are_actionable(self):
  self.assertEqual(summarize(b'pg_restore: error: unsupported version (1.16) in file header')['categories'],['INCOMPATIBLE_ARCHIVE'])
  self.assertEqual(summarize(b'ERROR: permission denied for schema private')['categories'],['INSUFFICIENT_PRIVILEGE'])
 def test_session_filter_excludes_readiness_probe_and_does_not_log_values(self):
  raw=b'pg_restore: error: could not execute query: ERROR: invalid value for parameter "private-option"\nCommand was: CREATE TABLE private_schema.private_table();'
  log=b'[pg_isready] FATAL:  3D000: database "private-db" does not exist\n[pg_isready] LOCATION: InitPostgres, postinit.c:123\n[adwaa_isolated_pg_restore] ERROR:  22023: invalid value for parameter "private-option"\n[adwaa_isolated_pg_restore] DETAIL: private-value\n[adwaa_isolated_pg_restore] LOCATION: validate_option, reloptions.c:123\n[adwaa_isolated_pg_restore] LOCATION: secret_validator, private_module.c:234'
  report=summarize(raw,log,scoped=True)
  self.assertEqual(report['sqlstates'],['22023'])
  self.assertEqual(report['categories'],['INVALID_CONFIGURATION_VALUE'])
  self.assertEqual(report['locations'],['RELATION_OPTIONS'])
  self.assertNotIn('private_module',json.dumps(report))
  self.assertNotIn('private-',json.dumps(report))
 def test_no_matching_session_does_not_blame_unrelated_failure(self):
  report=summarize(b'ERROR: unknown',b'[psql] ERROR:  22023: invalid',scoped=True)
  self.assertNotIn('sqlstates',report)
if __name__=='__main__':unittest.main()
