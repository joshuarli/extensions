use media

if args.len() != 1 { eprint "Usage: plan-media.xsh RECORDS.jsonl"; exit 2 }
for job in media.jobs(fp"{args[0]}")? {
  print (json.encode(job)?)
}
