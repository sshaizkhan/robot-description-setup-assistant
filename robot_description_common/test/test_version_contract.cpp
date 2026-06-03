// Copyright (c) 2026 Shahwaz Khan
// SPDX-License-Identifier: BSD-3-Clause
//
// robot_description_common is a CMake-only support package: it ships the
// `set_package_version()` / `robot_description_package()` macros and carries no
// C++ source of its own. There is therefore no runtime logic to unit test.
//
// What this package *does* provide is a contract: every package's version is
// parsed out of its package.xml with the regex
//   <version>([0-9]+\.[0-9]+\.[0-9]+)</version>
// (see robot_description_common/CMakeLists.txt and the -extras macro). This
// test re-implements that exact contract in C++ and runs it against this
// package's own package.xml, so a malformed or missing <version> tag — which
// would break every dependent package's build — is caught here.
//
// The test has no ROS or MoveIt dependency whatsoever.

#include <gtest/gtest.h>

#include <fstream>
#include <regex>
#include <sstream>
#include <string>

#ifndef PACKAGE_XML_PATH
#error "PACKAGE_XML_PATH must be defined by the build (path to package.xml)"
#endif

namespace
{
std::string readFile(const std::string& path)
{
  std::ifstream in(path);
  std::stringstream ss;
  ss << in.rdbuf();
  return ss.str();
}
}  // namespace

TEST(CommonVersionContract, PackageXmlExists)
{
  std::ifstream in(PACKAGE_XML_PATH);
  EXPECT_TRUE(in.good()) << "cannot open " << PACKAGE_XML_PATH;
}

TEST(CommonVersionContract, VersionTagMatchesSemverContract)
{
  const std::string xml = readFile(PACKAGE_XML_PATH);
  ASSERT_FALSE(xml.empty());

  // Exact regex contract used by the CMake macros.
  std::regex version_re(R"(<version>([0-9]+\.[0-9]+\.[0-9]+)</version>)");
  std::smatch match;
  ASSERT_TRUE(std::regex_search(xml, match, version_re))
      << "package.xml must contain a <version>X.Y.Z</version> tag";

  const std::string version = match[1].str();
  // Sanity: three dot-separated numeric components.
  std::regex semver(R"([0-9]+\.[0-9]+\.[0-9]+)");
  EXPECT_TRUE(std::regex_match(version, semver));
}

TEST(CommonVersionContract, PackageNameTagPresent)
{
  const std::string xml = readFile(PACKAGE_XML_PATH);
  std::regex name_re(R"(<name>\s*robot_description_common\s*</name>)");
  EXPECT_TRUE(std::regex_search(xml, name_re))
      << "package.xml <name> must be robot_description_common";
}

int main(int argc, char** argv)
{
  ::testing::InitGoogleTest(&argc, argv);
  return RUN_ALL_TESTS();
}
