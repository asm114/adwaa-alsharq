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
if __name__=='__main__':unittest.main()
