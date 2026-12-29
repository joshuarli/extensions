##! Save the supplied attachment bytes without replacing an existing file.

use media

if args.len() != 4 { eprint "Usage: save-media.xsh DIRECTORY FILENAME LIMIT LENGTH"; exit 2 }
let data = io.stdin_bytes()?
match media.publish(fp"{args[0]}", args[1], data, args[2].parse_int()?, length: args[3].parse_int()?) {
  Ok(status) => print (json.encode({status})?)
  Err(e) => {
    if e is media.Attachment.Response { print (json.encode({preview: e.message})?) } else { print (json.encode({error: e.message})?) }
  }
}
