use picture

test existing_webp_and_invalid_address {
  assert picture.to_webp("data:image/webp;base64,YWJj")? == b"abc"
  assert picture.to_webp("cid:1") is Err(_)
}

test redraws_camera_orientation {
  if process.which("osascript") is Err(_) or process.which("cwebp") is Err(_) {
    return test.skip("macOS with cwebp required.")
  }
  picture.check_encoder()
  let jpeg = p"tests/sideways.base64".read_text()?.trim()
  let webp = picture.to_webp("data:image/jpeg;base64," + jpeg)?
  assert webp[8..16] == b"WEBPVP8 "
  assert bytes.unpack_le(webp, 2, offset: 26)?.word_and(16383) == 2
  assert bytes.unpack_le(webp, 2, offset: 28)?.word_and(16383) == 4
  assert picture.to_webp("data:image/png;base64,AAAA") is Err(_)
}
